// Every create that lets the caller name the new row's id, and makes a random one when the caller names none, is either one the browser
// app's journal names before it logs and runs the request (browser/journal.ts CREATES_NAMED_BY_CALLER, through withCallerId), or is
// excused below with why. Otherwise a reload between "answered" and "saved" replays the create under a new id, and the page keeps an id
// the database does not have (docs/architecture/browser-app.md §4).
//
// What is found, by the syntax tree of src/ (not tests, not browser/) and of packages/contract/src:
//   1. a schema key `id: z.string().uuid().optional()` (also `.nullish()`, `.nullable().optional()`): the request may name a row;
//   2. a fallback to a random id: `x ?? randomUUID()` / `x ?? crypto.randomUUID()`, a parameter or destructured default `= randomUUID()`,
//      and the SQL `COALESCE($n, gen_random_uuid())`: the row gets a random id when the caller names none.
// Each place is keyed `<file>#<where>`: `post <path>` for a route handler written in place, else the enclosing named function, else the
// top-level declaration. A place that is neither in NAMED nor in EXCUSED turns this red, and so does an entry whose place is gone.
// NAMED is checked by behaviour: withCallerId must fill the key in an empty body sent to each path it lists.
// Limits: a schema that names its id with another key (`node_id`) is found only through its fallback (2); a route that reuses a listed
// service without being listed itself is not found (the service's entry names the routes it serves; read, not proven).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isUuid } from "@onden/markdown";
import { withCallerId } from "../../browser/journal.js";

const SRC = join(import.meta.dirname, "..", "..");
const CONTRACT = join(SRC, "..", "..", "contract", "src");

/** The places whose create the journal names: the POST paths (a sample of each, `x` for a path parameter) and the body key it fills. */
const NAMED: Record<string, Array<{ post: string; idKey: string }>> = {
  "contract:node.ts#DraftNode": [{ post: "/api/nodes", idKey: "id" }],
  "services/noteCreate.ts#createNote": [{ post: "/api/nodes", idKey: "id" }, { post: "/api/canvases", idKey: "id" }],
  "contract:node.ts#DuplicateNoteRequest": [{ post: "/api/nodes/x/duplicate", idKey: "id" }],
  "services/noteDuplicate.ts#duplicateNote": [{ post: "/api/nodes/x/duplicate", idKey: "id" }],
  "routes/edges.ts#post /": [{ post: "/api/edges", idKey: "id" }],
  "services/edgeWrites.ts#createEdge": [{ post: "/api/edges", idKey: "id" }],
  "routes/canvases.ts#createCanvasSchema": [{ post: "/api/canvases", idKey: "id" }],
  "routes/canvases.ts#post /": [{ post: "/api/canvases", idKey: "id" }],
  "modules/tasks/create.ts#createFields": [{ post: "/api/tasks", idKey: "id" }, { post: "/api/nodes/x/tasks", idKey: "id" }],
  "services/tasksStore.ts#createTaskNode": [{ post: "/api/tasks", idKey: "id" }, { post: "/api/nodes/x/tasks", idKey: "id" }],
  "modules/tasks/focus.ts#startFocusSchema": [{ post: "/api/tasks/focus", idKey: "id" }],
  "modules/tasks/focus.ts#startFocus": [{ post: "/api/tasks/focus", idKey: "id" }],
  "modules/rss/save.ts#saveItem": [{ post: "/api/rss/items/x/save", idKey: "node_id" }],
  "modules/external_calendars/routes.ts#post /": [{ post: "/api/external-calendars", idKey: "id" }],
  "services/tagPacks.ts#insertPackTag": [{ post: "/api/tags/import", idKey: "id" }],
  "services/tagViews.ts#viewRequestSchema": [{ post: "/api/nodes/x/views", idKey: "id" }, { post: "/api/tags/x/views", idKey: "id" }],
  "services/noteViews.ts#createNoteView": [{ post: "/api/nodes/x/views", idKey: "id" }],
  "services/tagViews.ts#appendTagView": [{ post: "/api/tags/x/views", idKey: "id" }],
  "routes/spaces.ts#post /": [{ post: "/api/spaces", idKey: "id" }],
  "services/spaces.ts#createSharedSpace": [{ post: "/api/spaces", idKey: "id" }],
};

/** The places the journal leaves alone, and why. A new entry needs a reason a replay is still right without the journal naming the row. */
// ratchet:list journalCallerIdExcused
const EXCUSED: Record<string, string> = {
  "routes/tags.ts#createTagSchema": "a tag made by name gets a derived id when the caller names none (tagHierarchy.ts createTag, derivedIdName.tag): every run makes the same one",
  "services/tagWrites.ts#insertTagRow": "callers pass the id (createTag a derived one, insertPackTag, siteConfig, workspaceModules); only the Notion importer passes none, an import no request names a row of",
  "services/standaloneTasks.ts#createStandaloneTask": "called by the Markdown importer (no id) and the backup restore (its own id), never with an id from a request body",
  "services/functionRefs.ts#insertOwnRef": "a function ref's id: no route takes it from the request, and none answers it to the page",
  "modules/review/cards.ts#setNoteCard": "the card's ref id: the request cannot name it and the answer does not carry it",
  "services/agentTools/getNode.ts#Args": "an agent tool's read: the id names the note to read, nothing is made",
  "services/agentTools/listChildren.ts#Args": "an agent tool's read: the id names the note whose children to list, nothing is made",
  "modules/slides/deckTools.ts#GetSlidesArgs": "an agent tool's read: the id names the deck to read, nothing is made",
};

function sourceFiles(dir: string, skip: ReadonlySet<string>): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return skip.has(e.name) ? [] : sourceFiles(path, skip);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts") ? [path] : [];
  });
}

// A field's `.describe("…")` after it says what it is and changes nothing about what it takes.
const OPTIONAL_UUID = /^z\.string\(\)\.uuid\(\)\.(optional\(\)|nullish\(\)|nullable\(\)\.optional\(\))(\.describe\(("(?:[^"\\]|\\.)*")\))?$/;
const RANDOM_CALL = /^(crypto\.)?randomUUID\(\)$/;
const SQL_FALLBACK = /COALESCE\(\$\d+(::uuid)?,\s*gen_random_uuid\(\)\)/;
const ROUTE_VERBS = new Set(["get", "post", "put", "patch", "delete", "all", "on"]);

/** `<where>` of a place: the route handler written in place around it, else the nearest named function, else the top-level declaration. */
function placeOf(node: ts.Node, source: ts.SourceFile): string {
  let fn: string | null = null;
  let top: string | null = null;
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression) && ROUTE_VERBS.has(at.expression.name.text)
      && at.arguments[0] && ts.isStringLiteral(at.arguments[0])) return `${at.expression.name.text} ${at.arguments[0].text}`;
    if (fn === null) {
      if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name && ts.isIdentifier(at.name)) fn = at.name.text;
      else if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && at.initializer
        && (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))) fn = at.name.text;
    }
    if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && at.parent.parent?.parent === source) top = at.name.text;
  }
  return fn ?? top ?? "(file)";
}

/** Every place a request may name a row or a row falls back to a random id, keyed `<file>#<where>`. */
function findPlaces(): Map<string, string> {
  const found = new Map<string, string>();
  const scan = (files: string[], keyOf: (path: string) => string) => {
    for (const path of files) {
      const text = readFileSync(path, "utf8");
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      const note = (node: ts.Node, what: string) => {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        found.set(`${keyOf(path)}#${placeOf(node, source)}`, `${what} (line ${line})`);
      };
      const visit = (n: ts.Node) => {
        if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "id" && OPTIONAL_UUID.test(n.initializer.getText(source))) note(n, "takes an optional id");
        else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && RANDOM_CALL.test(n.right.getText(source))) note(n, "falls back to a random id");
        else if ((ts.isParameter(n) || ts.isBindingElement(n)) && n.initializer && RANDOM_CALL.test(n.initializer.getText(source))) note(n, "defaults to a random id");
        else if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && SQL_FALLBACK.test(n.getText(source))) note(n, "falls back to a random id in SQL");
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
  };
  scan(sourceFiles(SRC, new Set(["test", "browser"])), (path) => relative(SRC, path).split(sep).join("/"));
  scan(sourceFiles(CONTRACT, new Set(["test"])), (path) => `contract:${relative(CONTRACT, path).split(sep).join("/")}`);
  return found;
}

describe("creates the browser journal must name (browser/journal.ts CREATES_NAMED_BY_CALLER)", () => {
  const found = findPlaces();

  it("every create that takes an optional id and else makes a random one is named by the journal or excused with a reason", () => {
    const unregistered = [...found].filter(([key]) => !(key in NAMED) && !(key in EXCUSED)).map(([key, what]) => `${key}: ${what}`);
    expect(unregistered, "add the route to CREATES_NAMED_BY_CALLER (browser/journal.ts) and to NAMED here, or to EXCUSED with why a replay is still right").toEqual([]);
  });

  it("no entry names a place that is gone (a stale entry would excuse the next create written there)", () => {
    expect([...Object.keys(NAMED), ...Object.keys(EXCUSED)].filter((key) => !found.has(key))).toEqual([]);
    expect(Object.keys(NAMED).filter((key) => key in EXCUSED)).toEqual([]);
  });

  it.each(Object.entries(NAMED).flatMap(([key, creates]) => creates.map((c) => [key, c.post, c.idKey] as const)))(
    "%s: withCallerId names `%s` with %s when the body names none",
    (_key, post, idKey) => {
      const logged = withCallerId({ method: "POST", path: post, headers: [], body: new TextEncoder().encode("{}").buffer as ArrayBuffer });
      const body = JSON.parse(new TextDecoder().decode(logged.body!)) as Record<string, unknown>;
      expect(typeof body[idKey] === "string" && isUuid(body[idKey] as string), JSON.stringify(body)).toBe(true);
    },
  );
});
