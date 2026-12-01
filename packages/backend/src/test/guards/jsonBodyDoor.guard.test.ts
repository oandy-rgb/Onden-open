// A request body becomes a value in one place: services/requestJson.ts (reached through routes/params.ts readJsonBody / parseBody, and
// routes/mcpProtocol.ts for the JSON-RPC body). Any other read of a request body as JSON skips the refusal of a body that repeats
// a key or has two keys that differ only in case.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dirname, "..", "..");

/** The reads of a request body as text or JSON that are not the shared door. */
const BARE_BODY_READ = [
  /\.req\.(?:json|text|arrayBuffer|formData)\(/,
  /\.req\.raw\.(?:json|text)\(/,
  /\.clone\(\)\.(?:json|text)\(/,
  /JSON\.parse\(\s*await\s+[\w.()]*\b(?:req|request|raw)\b[\w.()]*\.text\(\)/,
];

/** The only files that may read the body text: the shared reader, and the MCP route that must look at the body before the SDK transport does. */
const DOORS = new Set(["routes/params.ts", "routes/mcpProtocol.ts"]);

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

export function bareBodyReads(rel: string, text: string): string[] {
  if (DOORS.has(rel)) return [];
  const code = withoutComments(text);
  return BARE_BODY_READ.filter((re) => re.test(code)).map((re) => `${rel}: ${re}`);
}

const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
  return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
});

describe("one door for a request body as JSON", () => {
  it("no route or module reads a body except through routes/params.ts", () => {
    const found = sourceFiles(SRC).flatMap((path) => bareBodyReads(relative(SRC, path).split("\\").join("/"), readFileSync(path, "utf8")));
    expect(found).toEqual([]);
  });

  it("negative control: a bare call in a route is reported, a comment is not", () => {
    expect(bareBodyReads("routes/zz.ts", `router.post("/", async (c) => { const b = await c.req.json(); });`)).not.toEqual([]);
    expect(bareBodyReads("routes/zz.ts", `const b = JSON.parse(await c.req.raw.clone().text());`)).not.toEqual([]);
    expect(bareBodyReads("modules/x/routes.ts", `const b = await req.clone().json();`)).not.toEqual([]);
    expect(bareBodyReads("routes/zz.ts", `// c.req.json() is not allowed\nconst ok = await readJsonBody(c);`)).toEqual([]);
  });
});
