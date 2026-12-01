// numberedSql (dbKysely.ts): `$n` text plus its values as one fragment of a db query. Compiled only, no database needed.

import { describe, it, expect } from "vitest";
import { sql } from "kysely";
import { db, numberedSql } from "../dbKysely.js";

const compiled = (text: string, params: unknown[]) => numberedSql(text, params).compile(db);

describe("numberedSql", () => {
  it("binds each placeholder where it stands, a value used twice is sent twice, in the order of appearance", () => {
    const { sql: text, parameters } = compiled("a = $2 AND b = $1 AND c = $2", ["x", "y"]);
    expect(text).toBe("a = $1 AND b = $2 AND c = $3");
    expect(parameters).toEqual(["y", "x", "y"]);
  });

  it("leaves text without placeholders alone, and keeps casts next to a placeholder", () => {
    expect(compiled("deleted_at IS NULL", [])).toMatchObject({ sql: "deleted_at IS NULL", parameters: [] });
    expect(compiled("id = ANY($1::uuid[])", [["a", "b"]])).toMatchObject({ sql: "id = ANY($1::uuid[])", parameters: [["a", "b"]] });
  });

  it("numbers after the parameters around it", () => {
    const { sql: text, parameters } = sql`select ${1} where ${numberedSql("x = $1", ["v"])} and y = ${2}`.compile(db);
    expect(text).toBe("select $1 where x = $2 and y = $3");
    expect(parameters).toEqual([1, "v", 2]);
  });

  it("refuses a placeholder that has no value instead of binding NULL", () => {
    expect(() => compiled("a = $2", ["only one"])).toThrow(/\$2 has no value \(1 given\)/);
    expect(() => compiled("a = $1", [])).toThrow(/\$1 has no value \(0 given\)/);
    expect(() => compiled("a = $0", ["x"])).toThrow(/\$0 has no value/);
  });

  it("a value that is undefined or null is still a value", () => {
    expect(compiled("a = $1 AND b = $2", [null, undefined]).parameters).toEqual([null, undefined]);
  });
});
