// Guard: a fresh install (db/schema.sql) ends with the functions an upgraded one has (db/migrations), and a load of
// schema.sql that fails part way leaves nothing behind. Read from the text, no database: schemaDrift compares only
// version numbers and PGlite is built from the migrations, so a function cut short in schema.sql passed both.
// Not compared: pg_temp functions, which live only in the session of the migration that makes them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { functionsAfter, sqlStatements } from "../helpers/sqlFunctions.js";

const DB = fileURLToPath(new URL("../../../db", import.meta.url));
const schema = readFileSync(join(DB, "schema.sql"), "utf8");
const migrations = readdirSync(join(DB, "migrations")).filter((f) => f.endsWith(".sql")).sort()
  .map((from) => ({ from, sql: readFileSync(join(DB, "migrations", from), "utf8") }));

/** One line per function the two disagree about, naming the migration that defines it last. */
function differences(snapshot: string, upgrades: { from: string; sql: string }[]): string[] {
  const kept = (texts: { from: string; sql: string }[]) => new Map([...functionsAfter(texts)].filter(([name]) => !name.startsWith("pg_temp.")));
  const fresh = kept([{ from: "schema.sql", sql: snapshot }]);
  const upgraded = kept(upgrades);
  return [
    ...[...upgraded].flatMap(([name, fn]) => {
      const have = fresh.get(name);
      return !have ? [`${name}: not in schema.sql (${fn.from})`] : have.definition !== fn.definition ? [`${name}: differs from ${fn.from}`] : [];
    }),
    ...[...fresh.keys()].filter((name) => !upgraded.has(name)).map((name) => `${name}: only in schema.sql`),
  ];
}

describe("schema.sql has the functions of the migrations", () => {
  it("each one as its last migration defines it, and none besides", () => {
    expect(functionsAfter(migrations).size).toBeGreaterThan(100);
    expect(differences(schema, migrations), "copy the definition from the migration into db/schema.sql, word for word").toEqual([]);
  });

  const made = (name: string, body: string, attributes = "") => `CREATE OR REPLACE FUNCTION ${name} RETURNS void AS $$\n${body}\n$$ LANGUAGE plpgsql${attributes};\n`;
  const one = made("f(a int, b text DEFAULT 'x')", "BEGIN PERFORM 1; END;");

  it("reads pg_dump's spelling as the same function", () => {
    const dumped = "CREATE FUNCTION public.f(a integer, b text DEFAULT 'x'::text) RETURNS void\n    LANGUAGE plpgsql\n    AS $$\nBEGIN PERFORM 1; END;\n$$;";
    expect(differences(dumped, [{ from: "1", sql: one }])).toEqual([]);
  });

  it("names a changed body, attribute, missing function and leftover one", () => {
    const upgrades = [{ from: "1", sql: one + made("g()", "BEGIN END;", " SECURITY DEFINER") + made("h(uuid)", "BEGIN END;") }, { from: "2", sql: "DROP FUNCTION IF EXISTS public.h(uuid);" }];
    expect(differences(made("f(a int, b text DEFAULT 'x')", "BEGIN PERFORM 2; END;") + made("g()", "BEGIN END;") + made("h(uuid)", "BEGIN END;"), upgrades))
      .toEqual(["f(integer, text): differs from 1", "g(): differs from 1", "h(uuid): only in schema.sql"]);
    expect(differences("", [{ from: "1", sql: one }])).toEqual(["f(integer, text): not in schema.sql (1)"]);
  });

  it("sees a definition cut short, which runs into the next one", () => {
    const cut = one.replace("\n$$ LANGUAGE plpgsql;", "") + made("g()", "BEGIN END;");
    expect(differences(cut, [{ from: "1", sql: one + made("g()", "BEGIN END;") }])).toEqual(["f(integer, text): differs from 1", "g(): not in schema.sql (1)"]);
  });
});

describe("a load of schema.sql that stops part way", () => {
  // The Postgres image runs the file statement by statement and does not run it again on restart.
  it("leaves nothing: the whole file is one transaction", () => {
    const statements = sqlStatements(schema.split("\n").filter((line) => !line.startsWith("\\")).join("\n"));
    expect(statements[0]).toBe("BEGIN");
    expect(statements.at(-1)).toBe("COMMIT");
    expect(statements.filter((s) => /^(BEGIN|COMMIT|END|ROLLBACK|START TRANSACTION)\b/i.test(s))).toHaveLength(2);
  });
});
