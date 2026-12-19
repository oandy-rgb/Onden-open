// The typed query builder's calls (`db.selectFrom("t")`, `.innerJoin("t as x", …)`, `.insertInto("t")`, `.updateTable("t")`, `.deleteFrom("t")`),
// read from the syntax tree, for the static checks that used to look for SQL text: the spine write gate (test/spineGate.test.ts),
// the read classification (require-read-gate.js, test/readGuard.test.ts) and no-route-writes.js.
//
// A file that moves its SQL onto `db` has no `INSERT INTO` / `FROM content_nodes` text left, so a text search stops seeing it. The table is the
// first argument of the call, a string literal, so it is recognised by name and call, not by SQL text. The unit is the function, as in
// test/helpers/sqlWrites.ts: the outermost named function that holds the call.
import ts from "typescript";

export const WRITE_CALLS = new Set(["insertInto", "updateTable", "deleteFrom", "mergeInto"]);
/** `from` joins another table into an UPDATE (`updateTable("a").from("b as r")`). */
export const READ_CALLS = new Set(["selectFrom", "innerJoin", "leftJoin", "rightJoin", "fullJoin", "crossJoin", "from"]);
/** The tables whose reads need a read policy (require-read-gate.js: a subscription is a row of a space, a staged article is read through its source). */
export const WATCHED_READ_TABLES = new Set(["content_nodes", "rss_staging", "rss_subscriptions"]);
/** The tables that hold what a note says (its attributes, the stored texts of its versions, its arrows). A file that reads one is classified as a whole
 *  (require-read-gate.js STORES / NOTE_DATA_COVERED, or a bucket of its own); a statement is not judged here: these rows are read by the id of a note the
 *  caller already scoped, so no statement carries a scope of its own, and WATCHED_READ_TABLES (the per-statement check) stays what it was. */
export const NOTE_DATA_TABLES = new Set(["node_attributes", "blobs", "note_versions", "node_edges"]);
/** Calls that open or are the spine's own transaction: a write lexically inside one is atomic with its event. */
export const SPINE_CALLS = new Set(["mutate", "mutatePersonal", "withEventTransaction", "createNote", "runCascade"]);
/** Builders of a read scope in SQL (services/readPolicy.ts, spine/spaceAccess.ts, services/history/readableNotes.ts). */
export const SCOPE_BUILDERS = new Set(["readableScopeSql", "readableSpaceScopeSql", "spaceScopeSql", "spaceAccessSql", "readableSpaceIdsSql", "readableNotesSql"]);

function functionName(node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name?.getText() ?? "<anonymous>";
  if (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) return node.name.getText();
  return null;
}

/** `"content_nodes as n"` → `content_nodes`; null when the first argument is not a plain string. */
function tableOf(call) {
  const arg = call.arguments[0];
  if (!arg || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) return null;
  return arg.text.split(/\s+as\s+/i)[0].trim().replace(/^public\./, "");
}

const calleeName = (call) => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null);

/** Names of the calls (`readableScopeSql(`, `ns.readableScopeSql(`) anywhere under `node`. */
function calledNames(node) {
  const names = new Set();
  const visit = (n) => {
    if (ts.isCallExpression(n)) {
      if (ts.isIdentifier(n.expression)) names.add(n.expression.text);
      else if (ts.isPropertyAccessExpression(n.expression)) names.add(n.expression.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

const hasAny = (names, wanted) => [...names].some((n) => wanted.has(n));

/**
 * Every typed-builder call over a table, in source order:
 *   kind        "write" (insertInto, updateTable, deleteFrom, mergeInto) or "read" (selectFrom, a join, `from`)
 *   table       the table name, without alias or schema
 *   fn          the outermost named function that holds it ("<module>" outside every function)
 *   inSpineCall the call is lexically inside mutate(), mutatePersonal(), withEventTransaction(), createNote() or runCascade()
 *   scoped      (reads) the same statement carries a read scope: it calls a scope builder, or passes numberedSql(…) text while its function builds one.
 *               Not data flow: it says the statement is written with a scope, not that the scope is right (readPolicy.test.ts judges the scope).
 */
export function kyselyCalls(source, file = "file.ts") {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = [];
  const visit = (node, ancestors) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      const kind = WRITE_CALLS.has(name) ? "write" : READ_CALLS.has(name) ? "read" : null;
      const table = kind ? tableOf(node) : null;
      if (kind && table) {
        const fnNode = ancestors.find((a) => functionName(a) !== null);
        const statement = [...ancestors].reverse().find((a) => ts.isStatement(a));
        let scoped = false;
        if (kind === "read" && statement) {
          const inStatement = calledNames(statement);
          scoped = hasAny(inStatement, SCOPE_BUILDERS) || (inStatement.has("numberedSql") && !!fnNode && hasAny(calledNames(fnNode), SCOPE_BUILDERS));
        }
        out.push({
          kind, table, scoped,
          line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          fn: fnNode ? functionName(fnNode) : "<module>",
          inSpineCall: ancestors.some((a) => ts.isCallExpression(a) && ts.isIdentifier(a.expression) && SPINE_CALLS.has(a.expression.text)),
        });
      }
    }
    ts.forEachChild(node, (child) => visit(child, [...ancestors, node]));
  };
  visit(tree, []);
  return out;
}

/** Does the file read one of the tables that need a read policy through the typed builder? (the twin of require-read-gate.js readsNodes' text search) */
export const kyselyReadsWatchedTable = (source) => kyselyCalls(source).some((c) => c.kind === "read" && WATCHED_READ_TABLES.has(c.table));
/** Does the file read one of the NOTE_DATA_TABLES through the typed builder? */
export const kyselyReadsNoteData = (source) => kyselyCalls(source).some((c) => c.kind === "read" && NOTE_DATA_TABLES.has(c.table));
/** Whether `source` reads `table` with the typed builder (selectFrom, a join, `from`). */
export const kyselyReadsTable = (source, table) => kyselyCalls(source).some((c) => c.kind === "read" && c.table === table);

/** Does the file write a table through the typed builder? (the twin of no-route-writes.js sqlWriteIn's text search) */
export const kyselyWritesAny = (source) => kyselyCalls(source).some((c) => c.kind === "write");
