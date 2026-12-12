// Three claims about two writers on ONE server, each pinned at the API a client
// uses (PATCH /api/nodes/:id, GET /api/sync/conflicts, GET /api/events,
// GET /api/nodes/:id/versions). What each claim turned out to be, and the
// decision that makes it so, is in the comment above its `describe`.
//
// The rule these rest on (nodeUpdate.ts updateNode; docs/decisions/body-three-way-merge.md;
// docs/agents/decisions-core-sync.md F03/F04): a save that sends `base_markdown`
// is merged line by line onto what the server holds; lines both writers changed
// keep the save that ARRIVES later, and a BODY_CONFLICT event keeps the other
// text (the inbox reads it, useBodyConflicts; the losing tab is told,
// useBodyConflictNotice). Every save is also a version in the note's history.
// `/api/sync/conflicts` is a different thing: the notes whose units hold two heads
// that two DEVICES wrote without seeing each other (services/noteConflicts.ts).
//
// The property at the end draws a fresh fast-check seed when PROPS_SEED is set
// (helpers/propsConfig.ts); a red names the seed to replay.
//
// SAFETY: only runs against a *_test database (PGlite or Postgres); skips otherwise.

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { checkAsync } from "./helpers/propsConfig.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");

type Save = { markdown: string; base_markdown?: string };
type ConflictRegion = { base: string; incoming: string; current: string };

async function call(path: string, init: { method?: string; json?: unknown; key?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { origin: "http://localhost" };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  if (init.key) headers["Idempotency-Key"] = init.key;
  return app.request(path, {
    method: init.method ?? (init.json === undefined ? "GET" : "POST"),
    headers,
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
}

describe.skipIf(!isTestDb)("two writers on one server: what reaches the body, the conflict lists and history", () => {
  let space = "";
  let serial = 0;
  const stamp = Date.now();

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    const ws = await getWorkspaceId();
    space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
  });

  const createNote = async (markdown: string): Promise<string> => {
    const created = await call("/api/nodes", { json: { space_id: space, title: `WriteClaims ${stamp} ${serial++}`, markdown } });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: string }).id;
  };
  const save = async (id: string, body: Save, key?: string): Promise<void> => {
    const res = await call(`/api/nodes/${id}`, { method: "PATCH", json: body, key });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const listedConflicts = async (): Promise<string[]> =>
    ((await (await call("/api/sync/conflicts")).json()) as { notes: Array<{ note_id: string }> }).notes.map((n) => n.note_id);
  const bodyConflictEvents = async (id: string): Promise<ConflictRegion[][]> => {
    const res = await call(`/api/events?event_type=BODY_CONFLICT&target_id=${id}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { events: Array<{ payload: { conflicts: ConflictRegion[] } }> }).events.map((e) => e.payload.conflicts);
  };
  /** The note's history list as the app shows it (a burst of one person's saves is one row), or every save (`raw`). */
  const versionBodies = async (id: string, raw = false): Promise<string[]> =>
    ((await (await call(`/api/nodes/${id}/versions${raw ? "?raw=1" : ""}`)).json()) as Array<{ markdown: string }>).map((v) => v.markdown);

  // Claim 1 — "conflicts are never surfaced: the conflicts list is empty when two
  // writers edit the same note". Verdict: intended. On one server there is no
  // second head to list: the save resolves the overlap when it arrives, and the
  // overlap is surfaced as BODY_CONFLICT (inbox + notice) and a version.
  // `/api/sync/conflicts` lists only notes two devices changed without seeing each
  // other (noteConflicts.integration.test.ts: listed after an exchange).
  describe("claim 1: two writers, one note, one server", () => {
    const base = "# 標題\n\n第一行 one\n\n第二行 two\n";

    it("the same line rewritten by both: the later save is kept; the other text is a BODY_CONFLICT and a version, and /api/sync/conflicts does not list it", async () => {
      const id = await createNote(base);
      await save(id, { markdown: "# 標題\n\n第一行 one\n\n第二行 甲改的\n", base_markdown: base });
      await save(id, { markdown: "# 標題\n\n第一行 one\n\n第二行 乙改的\n", base_markdown: base });

      expect(await bodyOf(id)).toBe("# 標題\n\n第一行 one\n\n第二行 乙改的\n");
      const events = await bodyConflictEvents(id);
      expect(events).toHaveLength(1);
      expect(events[0]!.map((r) => r.current).join("")).toContain("甲改的");
      expect(await versionBodies(id)).toContain("# 標題\n\n第一行 one\n\n第二行 甲改的\n");
      expect(await listedConflicts(), "/api/sync/conflicts lists heads from devices, not a resolved same-server save").not.toContain(id);
    });

    it("different lines changed by each: both changes are in the body, nothing to resolve or list", async () => {
      const id = await createNote(base);
      await save(id, { markdown: "# 標題\n\n第一行 甲改的\n\n第二行 two\n", base_markdown: base });
      await save(id, { markdown: "# 標題\n\n第一行 one\n\n第二行 乙改的\n", base_markdown: base });

      expect(await bodyOf(id)).toBe("# 標題\n\n第一行 甲改的\n\n第二行 乙改的\n");
      expect(await bodyConflictEvents(id)).toHaveLength(0);
      expect(await listedConflicts()).not.toContain(id);
    });
  });

  // Claim 2 — "a write with no base (full-text overwrite) silently loses the other
  // writer's content". Verdict: reproduced as described, and it is the PATCH
  // contract today (updateNode: "baseMarkdown enables disjoint body merges"; a
  // PATCH changes exactly the keys sent). The other writer's text leaves the body
  // with no BODY_CONFLICT and no notice. It is still stored (every save is a
  // version: the unmerged list has it), but when both saves are one account's the
  // history list folds it away.
  // The app always sends a base for body saves (drafts.saveBody); the agent tool
  // refuses a body without one (note-writes.md, D87). Whether a REST body save
  // without a base should also be refused, or recorded as a conflict, is a
  // decision for the distributed line — this case turns red when it changes.
  describe("claim 2: a body save with no base_markdown", () => {
    const base = "第一行 one\n第二行 two\n第三行 three\n";

    it("current behaviour: it replaces the body whole — the other writer's newer line leaves the body, no BODY_CONFLICT is recorded, and the replaced body is only in the unmerged list", async () => {
      const replaced = "第一行 one\n第二行 two\n第三行 乙新加的\n";
      const id = await createNote(base);
      await save(id, { markdown: replaced, base_markdown: base });
      await save(id, { markdown: "第一行 甲改的\n第二行 two\n第三行 three\n" }); // no base

      expect(await bodyOf(id)).toBe("第一行 甲改的\n第二行 two\n第三行 three\n");
      expect(await bodyConflictEvents(id)).toHaveLength(0);
      // Stored: the unmerged list (the block history sheet reads it) has it.
      expect(await versionBodies(id, true)).toContain(replaced);
      // The history list folds one account's burst of saves into its last body; nothing (no conflict) starts a new row here.
      expect(await versionBodies(id)).not.toContain(replaced);
    });

    it("control: the same save WITH its base keeps the other writer's line", async () => {
      const id = await createNote(base);
      await save(id, { markdown: "第一行 one\n第二行 two\n第三行 乙新加的\n", base_markdown: base });
      await save(id, { markdown: "第一行 甲改的\n第二行 two\n第三行 three\n", base_markdown: base });

      expect(await bodyOf(id)).toBe("第一行 甲改的\n第二行 two\n第三行 乙新加的\n");
      expect(await bodyConflictEvents(id)).toHaveLength(0);
    });
  });

  // Claim 3 — "out-of-order replay of writes overwrites newer content". Verdict:
  // a replay (same Idempotency-Key) never does; writes arriving out of order do
  // only where the rule above says so — the same line from both, or no base —
  // and then the newer text is a BODY_CONFLICT (with a base) and a version. The
  // app never sends one tab's saves out of order: one lane, older first
  // (frontend lib/data/writeQueue.ts `serialized`), each save's base is the last
  // confirmed body, and a retry keeps its key.
  describe("claim 3: writes that arrive late or out of order", () => {
    const v0 = "第一行 one\n\n第二行 two\n\n第三行 three\n";
    const v1 = "第一行 甲一\n\n第二行 two\n\n第三行 three\n";
    const v2 = "第一行 甲一\n\n第二行 two\n\n第三行 甲二\n";
    // the same line written twice
    const w1 = "第一行 甲一\n\n第二行 two\n\n第三行 three\n";
    const w2 = "第一行 甲二\n\n第二行 two\n\n第三行 three\n";

    // The newer save rewrites the line the replayed one wrote: a replay taken as a new save would put the older text back (the case below).
    it("a replay of an applied save (same Idempotency-Key) after a newer save of the same line leaves the newer text", async () => {
      const id = await createNote(v0);
      const key = randomUUID();
      await save(id, { markdown: w1, base_markdown: v0 }, key);
      await save(id, { markdown: w2, base_markdown: w1 }, randomUUID());
      await save(id, { markdown: w1, base_markdown: v0 }, key); // replayed

      expect(await bodyOf(id)).toBe(w2);
      expect(await bodyConflictEvents(id)).toHaveLength(0);
    });

    it("one writer's two saves on different lines, arriving newer first: the body ends as the writer's last text", async () => {
      const id = await createNote(v0);
      await save(id, { markdown: v2, base_markdown: v1 }); // arrives first
      await save(id, { markdown: v1, base_markdown: v0 });

      expect(await bodyOf(id)).toBe(v2);
      expect(await bodyConflictEvents(id)).toHaveLength(0);
    });

    it("current behaviour: one writer's two saves of the SAME line, arriving newer first: the later arrival (the older text) is kept and the newer text is a BODY_CONFLICT and a version", async () => {
      const id = await createNote(v0);
      await save(id, { markdown: w2, base_markdown: w1 }); // arrives first
      await save(id, { markdown: w1, base_markdown: v0 });

      expect(await bodyOf(id)).toBe(w1);
      const kept = (await bodyConflictEvents(id)).flat().map((r) => r.current).join("");
      expect(kept).toContain("甲二");
      expect(await versionBodies(id)).toContain(w2);
    });

    it("current behaviour: saves with no base arriving out of order: the last to arrive is the body, no BODY_CONFLICT is recorded, and the newer body is only in the unmerged list", async () => {
      const id = await createNote(v0);
      await save(id, { markdown: v2 });
      await save(id, { markdown: v1 });

      expect(await bodyOf(id)).toBe(v1);
      expect(await bodyConflictEvents(id)).toHaveLength(0);
      expect(await versionBodies(id, true)).toContain(v2);
      expect(await versionBodies(id)).not.toContain(v2);
    });

    // One writer's chain of saves, each changing its own line (lines kept apart by
    // untouched ones), each with the previous text as its base, delivered in any
    // order: the body is the writer's last text and nothing is a conflict.
    it("any delivery order of a chain of saves on separate lines ends at the writer's last text", async () => {
      const chain = fc.integer({ min: 2, max: 4 }).chain((n) => fc.tuple(
        fc.constant(n),
        fc.shuffledSubarray([...Array(n).keys()], { minLength: n, maxLength: n }),
        fc.array(fc.stringMatching(/^[a-z一-龥]{1,6}$/), { minLength: n, maxLength: n }),
      ));
      await checkAsync(fc.asyncProperty(chain, async ([n, order, words]) => {
        // 2n + 1 lines, line 2i + 1 belongs to save i; the even lines never change.
        const lines = [...Array(2 * n + 1).keys()].map((i) => `行${i} base`);
        const texts = [lines.join("\n") + "\n"];
        for (let i = 0; i < n; i++) {
          lines[2 * i + 1] = `行${2 * i + 1} ${words[i]}${i}`;
          texts.push(lines.join("\n") + "\n");
        }
        const id = await createNote(texts[0]!);
        for (const i of order) await save(id, { markdown: texts[i + 1]!, base_markdown: texts[i]! });
        expect(await bodyOf(id)).toBe(texts[n]);
        expect(await bodyConflictEvents(id)).toHaveLength(0);
      }), 12);
    }, 60_000);
  });
});
