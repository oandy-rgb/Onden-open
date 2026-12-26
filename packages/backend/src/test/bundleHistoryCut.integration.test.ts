// THE CUT of a change bundle's versions (history-replication proposal §3.2, batch 4; spine/stampedBundle.ts THE CUT, spine/historyLayer.ts readBundleHistory): a version
// is minted in the transaction of its write, with that transaction's number, so the versions a bundle reads in its one snapshot are exactly those up to its cut, and
// the sender's history number of itself is that cut. On a real Postgres this runs two connections (a writer that commits, or holds its number, while the reader reads).
// PGlite has one connection: there the same facts are checked in sequence (no skip is possible without a second connection).
// realPostgresAlso: the bundle is read in one snapshot while another connection commits a version or holds its number
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { q, withTransaction } from "../db.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { HISTORY_LABEL } from "../spine/historyLayer.js";
import { bundleOf, type Have } from "../spine/stampedBundle.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { recordVersion } from "../spine/noteVersions.js";
import { stampTransaction } from "../spine/stamps.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { makeCaller } from "./helpers/stampedWorld.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe.skipIf(!isTestDb)("a bundle's versions never skip one that commits later", () => {
  let owner!: ActorCtx;
  let space = "";
  let node = "";
  const call = (method: string, path: string, body?: unknown) => makeCaller(owner)(method, path, body);
  /** The bundle for a receiver that holds `have`, through JSON; the versions it carries as (note, kind, positions). */
  const read = async (have: Have = {}, afterCut?: () => Promise<void>) => {
    const bundle = bundleOf(JSON.parse(JSON.stringify(await readChangeBundle(owner, WS, have, { afterCut, realign: [], to: null, before: null }))));
    const versions = bundle.history.flatMap((i) => (i.kind === "version" ? [i.version] : []));
    return { bundle, versions };
  };
  /** What a receiver holds after taking `bundle`, as the have of its next request (its own number of this node: the bundle's upTo). */
  const after = (bundle: { upTo: Record<string, Record<string, number>> }): Have => bundle.upTo;
  const note = async (title: string) => { const id = randomUUID(); await call("POST", "/api/nodes", { id, title, markdown: `${title} 0`, space_id: space }); return id; };

  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Version cut', $1) RETURNING id`, [`vcut-${Date.now()}`])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "Owner", role: "admin", type: "human" });
    await setModulesOn(WS, null);
    space = await makeSpace(WS, `vcut ${Date.now()}`, [{ id: owner.id, permission: "edit" }]);
    node = (await q<{ node_id: string }>(`SELECT node_id FROM sync_node WHERE singleton`)).rows[0]!.node_id;
  });

  it("a version committed between the read of the cut and the read of the versions is in neither (one snapshot), and in the next bundle", async () => {
    const id = await note("between");
    const first = await read();
    expect(first.bundle.holds[HISTORY_LABEL]![node]).toBe(first.bundle.cut);
    if (onPglite) { // one connection: a write cannot commit while the read snapshot is open; the plain facts only, the interleaving ran on a real Postgres
      await call("PATCH", `/api/nodes/${id}`, { markdown: "after" });
      const next = await read(after(first.bundle));
      expect(next.versions.some((v) => v.noteId === id && v.kind === "updated")).toBe(true);
      return;
    }
    // the writer is started here, outside the reader's transaction, and let go from inside the read (between the cut and the versions): its own connection, committed
    let go!: () => void;
    const started = new Promise<void>((r) => { go = r; });
    let between = false;
    const writer = started.then(() => call("PATCH", `/api/nodes/${id}`, { markdown: "between the two reads" })).then(() => { between = true; });
    const during = await read(after(first.bundle), async () => { go(); await writer; });
    expect(between).toBe(true);
    expect(during.bundle.holds[HISTORY_LABEL]![node]).toBe(during.bundle.cut);
    expect(during.versions.every((v) => v.positions.every(([o, n]) => o !== node || n <= during.bundle.cut))).toBe(true);
    expect(during.versions.some((v) => v.noteId === id && v.kind === "updated")).toBe(false);
    const next = await read(after(during.bundle));
    expect(next.versions.some((v) => v.noteId === id && v.kind === "updated" && v.positions.some(([o, n]) => o === node && n > during.bundle.cut))).toBe(true);
  }, 120_000);

  it("a writer that holds its number while the bundle is read: the bundle stops below it, and the next one carries its version", async () => {
    const id = await note("held");
    const first = await read();
    if (onPglite) {
      await call("PATCH", `/api/nodes/${id}`, { markdown: "after" });
      expect((await read(after(first.bundle))).versions.some((v) => v.noteId === id && v.kind === "updated")).toBe(true);
      return;
    }
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let taken!: (n: number) => void;
    const held = new Promise<number>((r) => { taken = r; });
    const writer = withTransaction(() => withEventTransaction(WS, async () => {
      await stampTransaction(WS, owner.id, { system: false, notAPerson: false });
      const text = `held number ${randomUUID()}`;
      const hash = createHash("sha256").update(text).digest("hex");
      await q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, octet_length($2)) ON CONFLICT DO NOTHING`, [hash, text]);
      await q(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, text]);
      await recordVersion({ workspaceId: WS, noteId: id, unit: "body", contentHash: hash, kind: "updated", title: "held" });
      taken(Number((await q<{ n: string }>(`SELECT (next_seq - 1)::text AS n FROM sync_clock WHERE workspace_id = $1`, [WS])).rows[0]!.n));
      await gate;
    }));
    const n = await held;
    await sleep(100);
    const during = await read(after(first.bundle));
    expect(during.bundle.cut).toBeLessThan(n);
    expect(during.bundle.holds[HISTORY_LABEL]![node]).toBeLessThan(n);
    expect(during.versions.some((v) => v.positions.some(([o, s]) => o === node && s === n))).toBe(false);
    release();
    await writer;
    const next = await read(after(during.bundle));
    expect(next.versions.some((v) => v.noteId === id && v.positions.some(([o, s]) => o === node && s === n))).toBe(true);
    expect(next.bundle.holds[HISTORY_LABEL]![node]).toBeGreaterThanOrEqual(n);
  }, 120_000);
});
