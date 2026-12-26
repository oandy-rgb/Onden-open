// 「存成新筆記」 and 「不要了」 on a row of the rescue list of 「最近刪除」 (permanent-delete redesign §2.5 option 1, 「子列的救回」; §7 batch 4's proof: 「存成新筆記」
// with its rows, on the database). A makes note N and tag T, B gets both. B, offline, renames N (its title and the slug the rename chose: one write), adds a
// paragraph and applies T to N; A, without seeing that, deletes N for good. The two meet (both orders). Then:
//   - both list one row: B's title (the slug part of that rename, never its own item), the paragraph's first words, 「連同 1 個標籤」 (from the row that hung on N);
//     no field name, id or stamp in what a row says;
//   - 「存成新筆記」 on B makes a note with that title and text, in N's space, with T applied, and sets the row aside: after one exchange the list is empty on both
//     nodes and they hold the same stamps (the set-aside travels as N's `*dismissed`, data shape 23);
//   - 「不要了」 on A: the list is empty on both, and the rescued text is kept on neither (the local clean-up stores only what nothing ended);
//   - the door refuses a set-aside that is not in its form (bundle_malformed), before anything is written;
//   - who may act: a person who cannot read N's space does not see the row and gets 404 on every action (「放回那天的日記」 too); one who may edit the space
//     but not manage it sees the row and is refused every action (setting writes aside cannot be undone, so it needs what the delete needed); a temporary
//     session is refused; none of them writes anything;
//   - two devices that each renamed and wrote N offline: 「存成新筆記」 holds both texts and both titles;
//   - two 「存成新筆記」 (or 「不要了」) at once: the second reads the row under the event lock, finds it gone and answers 404; one note, one set-aside event.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import type { ActorCtx } from "../types.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { openAs } from "./helpers/sessionWorld.js";
import { makeCaller } from "./helpers/stampedWorld.js";
import { bundleFor, exchange, expectSame, take, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const N = "e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5";
type Row = { id: string; title: string | null; items: { kind: string; title?: string; preview?: string; count?: number }[]; with: { kind: string; count: number }[] };
const listOn = (p: Peer) => onNode(p.node, async () => ((await p.call("GET", "/api/history/rescues")) as { rows: Row[] }).rows);
const textKept = (p: Peer, words: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1 AND kept_value ->> 'text' LIKE $2) + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1 AND value LIKE $2))::text AS n`,
  [p.ws, `%${words}%`])).rows[0]!.n));

/** N with B's offline writes, deleted for good on A; exchanged in `order`. Returns the peers and T. */
async function rescued(order: "A first" | "B first", { rename = true }: { rename?: boolean } = {}): Promise<{ a: Peer; b: Peer; tag: string }> {
  const [a, b] = await threePeers(open);
  await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: N, title: "期中報告草稿", markdown: "第一段", space_id: a!.space }));
  const tag = await onNode(a!.node, async () => String((await a!.call("POST", "/api/tags", { name: "報告" })).id));
  await exchange(a!, b!);
  await onNode(b!.node, async () => {
    if (rename) await b!.call("PATCH", `/api/nodes/${N}`, { title: "期中報告（改）" });
    await b!.call("PATCH", `/api/nodes/${N}`, { markdown: "第一段\n\n筆電離線時補的一段" });
    await b!.call("PUT", `/api/nodes/${N}/tags/${tag}`);
  });
  await onNode(a!.node, async () => {
    await a!.call("DELETE", `/api/nodes/${N}`);
    const plan = (await a!.call("GET", `/api/nodes/${N}/purge-preview`)) as { ids: string[] };
    await a!.call("POST", `/api/nodes/${N}/purge`, { expected_ids: plan.ids });
  });
  const pairs = order === "A first" ? [[a!, b!], [b!, a!]] as const : [[b!, a!], [a!, b!]] as const;
  for (let k = 0; k < 2; k++) for (const [x, y] of pairs) await exchange(x, y);
  return { a: a!, b: b!, tag };
}

/** 「存成新筆記」 carries the person's-language title for a rescue that has none of its own (the backend has no wording). */
const SAVE_BODY = { default_title: "Rescued content" };
const outcome = (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: Error) => e.message);
const statusOf = (s: string): string => s === "ok" ? "ok" : (/→ (\d{3})/.exec(s)?.[1] ?? s);
/** What A holds of the rescue's outcome: the notes titled as B's rename, the set-aside events. */
const written = async (ws: string) => (await q<{ notes: string; set_asides: string }>(
  `SELECT (SELECT count(*) FROM content_nodes WHERE workspace_id = $1 AND title = '期中報告（改）' AND deleted_at IS NULL)::text AS notes,
          (SELECT count(*) FROM domain_events WHERE workspace_id = $1 AND event_type = 'RESCUE_SET_ASIDE')::text AS set_asides`, [ws])).rows[0]!;
const writtenOn = (p: Peer) => onNode(p.node, () => written(p.ws));

describe.skipIf(!isTestDatabase())("the rescue list's actions on the database", () => {
  for (const order of ["A first", "B first"] as const) {
    it(`both nodes list B's rename, its paragraph and 「連同 1 個標籤」; 「存成新筆記」 on B makes the note with T and empties the list on both (${order})`, async () => {
      const { a, b, tag } = await rescued(order);
      for (const p of [a, b]) {
        const rows = await listOn(p);
        expect(rows.map((r) => ({ title: r.title, items: r.items, with: r.with })), `${p.name}: one row, in words`).toEqual([{
          title: "期中報告（改）",
          items: [{ kind: "title", title: "期中報告（改）" }, { kind: "body", preview: "第一段 筆電離線時補的一段" }],
          with: [{ kind: "tag", count: 1 }],
        }]);
        expect(JSON.stringify(rows), "no field name or stamp in what a row says").not.toMatch(/slug|origin|"seq"|"field"/);
      }
      const saved = await onNode(b.node, () => b.call("POST", `/api/history/rescues/${N}/save`, SAVE_BODY)) as { note_id: string };
      const made = await onNode(b.node, async () => (await q<{ title: string; markdown: string; tagged: boolean }>(
        `SELECT n.title, n.markdown, EXISTS (SELECT 1 FROM node_tags t WHERE t.node_id = n.id AND t.tag_id = $2) AS tagged FROM content_nodes n WHERE n.id = $1`, [saved.note_id, tag])).rows[0]);
      expect(made, "the new note: B's title and text, with T").toMatchObject({ title: "期中報告（改）", markdown: "第一段\n\n筆電離線時補的一段", tagged: true });
      expect(await listOn(b), "B's list is empty").toEqual([]);
      await exchange(b, a); await exchange(a, b);
      expect(await listOn(a), "A's list is empty once it takes the set-aside").toEqual([]);
      await expectSame(a, b, "after 「存成新筆記」");
    }, 600_000);

    it(`a rescue without a title of its own is saved under the title the screen sent, never a wording of the backend (${order})`, async () => {
      const { b } = await rescued(order, { rename: false });
      const saved = await onNode(b.node, () => b.call("POST", `/api/history/rescues/${N}/save`, { default_title: "Rescued content" })) as { note_id: string };
      const made = await onNode(b.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [saved.note_id])).rows[0]);
      expect(made?.title).toBe("Rescued content");
      expect(await onNode(b.node, () => b.call("POST", `/api/history/rescues/${N}/save`, {}).then(() => "taken", (e: Error) => e.message)), "no title sent: refused").toMatch(/400|404/);
    }, 600_000);

    it(`「不要了」 on A empties the list on both and keeps the rescued text on neither (${order})`, async () => {
      const { a, b } = await rescued(order);
      expect(await textKept(a, "筆電離線時補的一段"), "control: A keeps the rescued text before").toBeGreaterThan(0);
      await onNode(a.node, () => a.call("POST", `/api/history/rescues/${N}/dismiss`));
      await exchange(a, b); await exchange(b, a);
      for (const p of [a, b]) {
        expect(await listOn(p), `${p.name}: the list`).toEqual([]);
        expect(await textKept(p, "筆電離線時補的一段"), `${p.name}: the rescued text is kept nowhere`).toBe(0);
      }
      await expectSame(a, b, "after 「不要了」");
      // a second 「不要了」 finds nothing
      expect(await onNode(a.node, () => a.call("POST", `/api/history/rescues/${N}/dismiss`).then(() => "taken", (e: Error) => e.message))).toContain("404");
    }, 600_000);
  }

  it("「存成新筆記」 keeps every version: two devices each renamed and wrote offline, and both texts and both titles are in the new note", async () => {
    const [a, b, c] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: N, title: "草稿", markdown: "第一段\n\n- [ ] 交報告 ^abc123", space_id: a!.space }));
    await exchange(a!, b!); await exchange(a!, c!);
    for (const [p, who] of [[b!, "B"], [c!, "C"]] as const) {
      await onNode(p.node, () => p.call("PATCH", `/api/nodes/${N}`, { title: `草稿（${who}）`, markdown: `第一段\n\n- [ ] 交報告 ^abc123\n\n${who} 寫的` }));
    }
    await onNode(a!.node, async () => {
      await a!.call("DELETE", `/api/nodes/${N}`);
      const plan = (await a!.call("GET", `/api/nodes/${N}/purge-preview`)) as { ids: string[] };
      await a!.call("POST", `/api/nodes/${N}/purge`, { expected_ids: plan.ids });
    });
    for (let k = 0; k < 2; k++) for (const p of [b!, c!]) { await exchange(p, a!); await exchange(a!, p); }
    const [listed] = await listOn(a!);
    expect(listed!.items.filter((x) => x.kind === "title").map((x) => x.title).sort(), "the list shows both titles before anything is let go").toEqual(["草稿（B）", "草稿（C）"]);
    expect(listed!.items.filter((x) => x.kind === "body").map((x) => x.preview!.slice(-4)).sort(), "and both texts").toEqual(["B 寫的", "C 寫的"]);
    const made = await onNode(a!.node, async () => {
      const saved = (await a!.call("POST", `/api/history/rescues/${N}/save`, SAVE_BODY)) as { note_id: string };
      return (await q<{ title: string; markdown: string }>(`SELECT title, markdown FROM content_nodes WHERE id = $1`, [saved.note_id])).rows[0]!;
    });
    const all = `${made.title}\n${made.markdown}`;
    for (const words of ["草稿（B）", "草稿（C）", "B 寫的", "C 寫的"]) expect(all).toContain(words);
    expect(await listOn(a!), "the row is done").toEqual([]);
  }, 600_000);

  it("the door refuses a set-aside that is not in its form, before anything is written", async () => {
    const { a, b } = await rescued("A first");
    await onNode(a.node, () => a.call("POST", `/api/history/rescues/${N}/dismiss`));
    const bundle: ChangeBundle = await bundleFor(a, b);
    const setAside = bundle.items.flatMap((x) => (x.kind === "row" ? x.stamps : [x.stamp])).find((s) => s.field === "*dismissed");
    expect(setAside, "control: the set-aside travels").toBeDefined();
    (setAside!.meta as { items: unknown[] }).items = [];
    const refused = await take(b, bundle).then(() => null, (e: { code?: string }) => e.code);
    expect(refused).toBe("bundle_malformed");
    expect((await listOn(b)).length, "nothing of it was written").toBe(1);
  }, 600_000);

  it("who may act on a row: not readable → 404 and no row; edit but not manage → refused; a temporary session → refused; none writes anything", async () => {
    const { a } = await rescued("A first");
    const before = await writtenOn(a);
    // People are written on the main server and never arrive by a bundle (spine/actorsInBundles.ts), so the people of this test live in a transaction on A that is
    // rolled back at the end: A is left as it was, and the exchange after the test carries nothing of them.
    class Seen { constructor(readonly value: Record<string, unknown>) {} }
    const seen = await onNode(a.node, () => withTransaction(async () => {
      const person = async (name: string, permission: "edit" | null): Promise<ActorCtx> => {
        const id = randomUUID();
        await q(`INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, $3, 'human')`, [id, a.ws, name]);
        if (permission) await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, $3)`, [a.space, id, permission]);
        return { id, name, type: "human" };
      };
      const opened = await openAs({ id: a.owner.id, ext: "", ctx: a.owner }, a.ws, { spaces: [{ spaceId: a.space, permission: "edit" }] });
      const sessionActor = (await q<{ id: string }>(`SELECT actor_id::text AS id FROM participant_sessions WHERE id = $1`, [opened.sessionId])).rows[0]!.id;
      const asWho = async (who: ActorCtx) => {
        const call = makeCaller(who);
        const rows = await call("GET", "/api/history/rescues").then((r: { rows: Row[] }) => r.rows.length, (e: Error) => statusOf(e.message));
        return {
          rows, save: statusOf(await outcome(call("POST", `/api/history/rescues/${N}/save`, SAVE_BODY))), dismiss: statusOf(await outcome(call("POST", `/api/history/rescues/${N}/dismiss`))),
          putBack: statusOf(await outcome(call("POST", `/api/history/rescues/${N}/put-back-into-day`))),
        };
      };
      const outsider = await asWho(await person("Outsider", null));
      const editor = await asWho(await person("Editor", "edit"));
      const session = await asWho({ id: sessionActor, name: "session", type: "session" });
      throw new Seen({ outsider, editor, session, written: await written(a.ws) });
    }).then(() => { throw new Error("rolled back"); }, (e: unknown) => { if (e instanceof Seen) return e.value; throw e; }));
    expect(seen.outsider, "cannot read the space: no row, 404 on every action").toEqual({ rows: 0, save: "404", dismiss: "404", putBack: "404" });
    expect(seen.editor, "may edit, not manage: sees the row, refused every action (「放回那天的日記」 before it asks which day)").toEqual({ rows: 1, save: "403", dismiss: "403", putBack: "403" });
    expect((seen.session as { save: string }).save, "a temporary session: save refused").toBe("403");
    expect((seen.session as { dismiss: string }).dismiss, "a temporary session: dismiss refused").toBe("403");
    expect((seen.session as { putBack: string }).putBack, "a temporary session: put-back refused").toBe("403");
    expect(seen.written, "nothing of any of them was written").toEqual(before);
    expect((await listOn(a)).length, "the row is still there for the owner").toBe(1);
  }, 600_000);

  for (const action of ["save", "dismiss"] as const) {
    it(`two 「${action === "save" ? "存成新筆記" : "不要了"}」 at once: one goes through, the other answers 404; one note at most, one set-aside event`, async () => {
      const { a } = await rescued("A first");
      const before = await writtenOn(a);
      const results = await onNode(a.node, () => Promise.all([0, 1].map(() => outcome(a.call("POST", `/api/history/rescues/${N}/${action}`, SAVE_BODY)))));
      expect(results.map(statusOf).sort(), "one ok, one 404").toEqual(["404", "ok"]);
      const after = await writtenOn(a);
      expect(Number(after.set_asides) - Number(before.set_asides), "one set-aside event").toBe(1);
      expect(Number(after.notes) - Number(before.notes), "notes made").toBe(action === "save" ? 1 : 0);
    }, 600_000);
  }
});
