// The ids the database derives itself (onden_uuid5, migration 363) are the ones the app derives, and it works them out
// without pgcrypto: in Safari pgcrypto's digest() sometimes never works, and the browser version then did not open.
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DERIVED_ID_NAMESPACE } from "@onden/markdown";
import { q } from "../db.js";
import { uuidV5 } from "../utils.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

describe.skipIf(!isTestDatabase())("ids derived inside the database", () => {
  it("onden_sha1 is SHA-1 for every length across three blocks", async () => {
    const texts = Array.from({ length: 193 }, (_, length) => randomBytes(length));
    const { rows } = await q<{ hash: string }>("SELECT encode(onden_sha1(t), 'hex') AS hash FROM unnest($1::bytea[]) WITH ORDINALITY AS x(t, n) ORDER BY n", [texts]);
    expect(rows.map((r) => r.hash)).toEqual(texts.map((t) => createHash("sha1").update(t).digest("hex")));
  });

  it("onden_uuid5 gives the id the app gives", async () => {
    const names = ["", "default-space/1", "個人空間/安迪 🗒️", `review-state/${"a".repeat(36)}/${"b".repeat(36)}`];
    const { rows } = await q<{ id: string }>("SELECT onden_uuid5($1, name) AS id FROM unnest($2::text[]) WITH ORDINALITY AS x(name, n) ORDER BY n", [DERIVED_ID_NAMESPACE, names]);
    expect(rows.map((r) => r.id)).toEqual(names.map((name) => uuidV5(DERIVED_ID_NAMESPACE, name)));
  });

  it("no function of the schema asks pgcrypto for anything", async () => {
    const { rows } = await q<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
       WHERE n.nspname = current_schema() AND l.lanname IN ('sql', 'plpgsql') AND p.prosrc ~ '\\m(digest|hmac|crypt|gen_salt|gen_random_bytes|encrypt|decrypt|pgp_\\w+)\\('`);
    expect(rows).toEqual([]);
  });
});
