// The map page's data (modules/map/places.ts) and its base map (modules/map/basemap.ts), against a real database:
//   * a reader gets exactly the places of the notes they may read (a space they are not in, a note in the trash and
//     a value that is not a place are left out), and the count of their notes without one, by space and month;
//   * the list and the count read the note's day by the same rule as the app's dayNoteDate (a day note's title);
//   * the base map is given in parts (Range) to a signed-in person only; no file is `basemap: false` and a 404.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayNoteDate, isCalendarDay } from "@onden/markdown";
import { encodePlace, PLACE_ATTR } from "@onden/markdown/place";
import { pool, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import { mapModule } from "../modules/map/index.js";
import { mapPlaces } from "../modules/map/places.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx | null = null;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
mapModule.registerRoutes!(app);

type Places = { places: Array<{ id: string; name: string; lat: number; lng: number; day: string; excerpt: string; spaceId: string | null }>; missing: Array<{ spaceId: string | null; month: string; count: number }>; basemap: boolean; placesCutOff: number };
const PLACE = (name: string, lat = 25.03, lng = 121.56) => encodePlace({ name, lat, lng });

describe.skipIf(!isTestDb)("the map page's places and base map (DB)", () => {
  let owner: ActorCtx, reader: ActorCtx;
  let shared = "", privateSpace = "";
  const ids: Record<string, string> = {};

  async function note(key: string, title: string, space: string, opts: { place?: string; created?: string; trashed?: boolean } = {}) {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, created_at, deleted_at)
       VALUES ($1,'manual','content',$2,$3,$4,$5::timestamptz,$6::timestamptz) RETURNING id::text`,
      [workspaceId, title, `s-${randomUUID()}`, `${title}\n\nWe walked by the river.`, opts.created ?? "2026-12-03T04:00:00Z", opts.trashed ? "2026-12-04T00:00:00Z" : null],
    )).rows[0]!.id;
    await putInSpace(id, space);
    if (opts.place) await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1,$2,$3,$4)`, [workspaceId, id, PLACE_ATTR, opts.place]);
    ids[key] = id;
  }

  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Map',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, { id: "", name: "Owner", role: "admin", type: "human" });
    reader = await persistActor(workspaceId, { id: "", name: "Reader", role: "member", type: "human" });
    shared = await makeSpace(workspaceId, "Shared", [{ id: owner.id, role: "manager" }, { id: reader.id, permission: "view" }]);
    privateSpace = await makeSpace(workspaceId, "Owner only", [{ id: owner.id, role: "manager" }]);
    await note("shared", "Riverside", shared, { place: PLACE("淡水老街") });
    await note("day", "2026-11-30", shared, { place: PLACE("九份", 25.1, 121.84), created: "2026-12-02T01:00:00Z" });
    await note("private", "Secret trip", privateSpace, { place: PLACE("Owner's home") });
    await note("trashed", "Old trip", shared, { place: PLACE("Gone"), trashed: true });
    await note("bad", "Broken value", shared, { place: "台北" });
    // Titles that look like a day and are not one (the app's dayNoteDate says no): they keep the day they were made.
    await note("feb30", "2026-02-30", shared, { place: PLACE("Feb 30"), created: "2026-09-05T04:00:00Z" });
    await note("notLeap", "2025-02-29", shared, { place: PLACE("Not leap"), created: "2026-09-06T04:00:00Z" });
    await note("apr31", "2026-04-31", shared, { place: PLACE("Apr 31"), created: "2026-09-07T04:00:00Z" });
    await note("leap", "2024-02-29", shared, { place: PLACE("Leap day"), created: "2026-09-08T04:00:00Z" });
    await note("none1", "No place A", shared);
    await note("none2", "No place B", shared, { created: "2026-10-10T04:00:00Z" });
  });
  afterAll(async () => { await pool.end(); });

  const read = async (as: ActorCtx | null) => { actor = as; return app.request("/api/map/places"); };

  it("a reader gets the places they may read, and nothing of a space they are not in", async () => {
    const body = (await (await read(reader)).json()) as Places;
    expect(body.places.map((p) => p.id).sort()).toEqual([ids.shared, ids.day, ids.feb30, ids.notLeap, ids.apr31, ids.leap].sort());
    expect(JSON.stringify(body)).not.toContain("Owner's home");
    const river = body.places.find((p) => p.id === ids.shared)!;
    expect(river).toMatchObject({ name: "淡水老街", lat: 25.03, lng: 121.56, spaceId: shared });
    expect(river.excerpt).toContain("We walked by the river");
  });

  it("control: the owner, who reads both spaces, gets the private place too", async () => {
    const body = (await (await read(owner)).json()) as Places;
    expect(body.places.map((p) => p.id)).toContain(ids.private);
    expect(body.places.map((p) => p.id)).not.toContain(ids.trashed);
    expect(body.places.map((p) => p.id)).not.toContain(ids.bad);
  });

  it("a day note belongs to its own day, as dayNoteDate says; another note to the day it was made", async () => {
    const body = (await (await read(reader)).json()) as Places;
    const day = body.places.find((p) => p.id === ids.day)!;
    expect(day.day).toBe(dayNoteDate({ title: "2026-11-30" }));
    expect(dayNoteDate({ title: "Riverside" })).toBeNull();
    expect(body.places.find((p) => p.id === ids.shared)!.day).toBe("2026-12-03");
  });

  it("a title that looks like a day but is not one (2026-02-30) is no day note: the day it was made, like dayNoteDate says", async () => {
    const body = (await (await read(reader)).json()) as Places;
    const dayOf = (key: string) => body.places.find((p) => p.id === ids[key])!.day;
    expect(dayNoteDate({ title: "2026-02-30" })).toBeNull();
    expect(dayOf("feb30")).toBe("2026-09-05");
    expect(dayOf("notLeap")).toBe("2026-09-06");
    expect(dayOf("apr31")).toBe("2026-09-07");
    // Control: a real day, a leap day included, is its own day whatever day the note was made.
    expect(dayOf("leap")).toBe("2024-02-29");
    expect(dayNoteDate({ title: "2024-02-29" })).toBe("2024-02-29");
  });

  it("the SQL calendar-day rule says what isCalendarDay says, over every month's edges and the leap years", async () => {
    const titles = ["2026-02-30", "2025-02-29", "2024-02-29", "2000-02-29", "1900-02-29", "2026-04-31", "2026-04-30", "2026-01-31", "2026-12-31",
      "2026-13-01", "2026-00-10", "2026-01-00", "2026-01-32", "2026-1-05", "26-01-05", "2026-01-05 ", "２０２６-01-05", "abcd-01-05", "2026-06-31", "2026-09-31", "2026-11-31"];
    const own = await makeSpace(workspaceId, "Edge days", [{ id: owner.id, role: "manager" }]);
    const made = new Map<string, string>();
    for (const [i, title] of titles.entries()) {
      await note(`edge${i}`, title, own, { place: PLACE(`Edge ${i}`), created: "2026-07-01T04:00:00Z" });
      made.set(ids[`edge${i}`]!, title);
    }
    const body = (await (await read(owner)).json()) as Places;
    for (const [id, title] of made) {
      expect(body.places.find((p) => p.id === id)!.day, title).toBe(isCalendarDay(title) ? title : "2026-07-01");
    }
    // Control: the list has both kinds, so the comparison is not vacuous.
    expect(titles.filter(isCalendarDay).length).toBeGreaterThanOrEqual(5);
    expect(titles.filter((t) => !isCalendarDay(t)).length).toBeGreaterThan(5);
  });

  it("when more notes have a place than the server lists, the answer says how many were left off (and none when all fit)", async () => {
    const all = ((await (await read(reader)).json()) as Places).places.length;
    // The reader's notes that carry a stored place: the pins plus "Broken value", which is a row but no pin.
    const rows = all + 1;
    const cut = await mapPlaces(reader, workspaceId, rows - 2);
    expect(cut.placesCutOff).toBe(2);
    expect(cut.places.length).toBeLessThanOrEqual(rows - 2);
    expect((await mapPlaces(reader, workspaceId, rows)).placesCutOff).toBe(0);
    expect(((await (await read(reader)).json()) as Places).placesCutOff).toBe(0);
  });

  it("counts the notes without a place by space and month", async () => {
    const body = (await (await read(reader)).json()) as Places;
    const of = (month: string) => body.missing.find((m) => m.spaceId === shared && m.month === month)?.count ?? 0;
    // No place A in December, No place B in October. The trashed note is no note; a stored value the write rule would refuse
    // (Broken value) is neither a pin nor counted — the write path never stores one.
    expect(of("2026-12")).toBe(1);
    expect(of("2026-10")).toBe(1);
    expect(body.missing.some((m) => m.spaceId === privateSpace)).toBe(false);
  });

  it("someone not signed in gets nothing", async () => {
    expect((await read(null)).status).toBe(401);
    actor = null;
    expect((await app.request("/api/map/basemap.pmtiles")).status).toBe(401);
  });

  it("the base map: no file is `basemap: false` and a 404; a file is given whole or in parts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "onden-map-"));
    const file = join(dir, "basemap.pmtiles");
    vi.stubEnv("ONDEN_MAP_TILES", join(dir, "missing.pmtiles"));
    try {
      expect(((await (await read(reader)).json()) as Places).basemap).toBe(false);
      actor = reader;
      expect((await app.request("/api/map/basemap.pmtiles")).status).toBe(404);
      writeFileSync(file, Buffer.from("0123456789abcdef"));
      vi.stubEnv("ONDEN_MAP_TILES", file);
      expect(((await (await read(reader)).json()) as Places).basemap).toBe(true);
      actor = reader;
      const part = await app.request("/api/map/basemap.pmtiles", { headers: { Range: "bytes=4-7" } });
      expect(part.status).toBe(206);
      expect(part.headers.get("Content-Range")).toBe("bytes 4-7/16");
      expect(part.headers.get("Cache-Control")).toMatch(/^private/);
      expect(await part.text()).toBe("4567");
      const whole = await app.request("/api/map/basemap.pmtiles");
      expect(whole.status).toBe(200);
      expect(await whole.text()).toBe("0123456789abcdef");
      expect((await app.request("/api/map/basemap.pmtiles", { headers: { Range: "bytes=99-" } })).status).toBe(416);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
