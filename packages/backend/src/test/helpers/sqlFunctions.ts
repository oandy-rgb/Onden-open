// The functions a sequence of SQL texts leaves a database with, read from the text (no database): what
// guards/schemaFunctions.guard.test.ts compares between db/schema.sql and db/migrations. It reads CREATE [OR REPLACE]
// FUNCTION and DROP FUNCTION statements; a function made or dropped by dynamic SQL inside a DO block is not seen.

/** The statements of a script, comments removed; `;` inside quotes and dollar quotes does not end one. */
export function sqlStatements(text: string): string[] {
  const statements: string[] = [];
  // comment | quoted (string, identifier, dollar body) | statement end; everything between is copied as it is
  const token = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|(?<![\w$])(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|;/g;
  let current = "", at = 0;
  for (const m of text.matchAll(token)) {
    current += text.slice(at, m.index);
    at = m.index + m[0].length;
    if (m[0] === ";") { statements.push(current.trim()); current = ""; }
    else if (!m[0].startsWith("--") && !m[0].startsWith("/*")) current += m[0];
  }
  statements.push((current + text.slice(at)).trim());
  return statements.filter(Boolean);
}

const TYPE_ALIASES: Record<string, string> = {
  int: "integer", int4: "integer", int8: "bigint", bool: "boolean", float8: "double precision", varchar: "character varying",
  timestamptz: "timestamp with time zone",
};
const oneSpace = (s: string) => s.replace(/\s+/g, " ").trim();
const bare = (s: string) => oneSpace(s).toLowerCase().replace(/"/g, "").replace(/\bpublic\./g, "");
const typeName = (s: string) => bare(s).replace(/\b[a-z0-9_]+\b/g, (word) => TYPE_ALIASES[word] ?? word);

/** `text` split at the commas that are not inside parentheses. */
function topLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    if (i === list.length || (list[i] === "," && depth === 0)) { parts.push(list.slice(start, i)); start = i + 1; }
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The position of the parenthesis closing the one at `open`. */
function closing(text: string, open: number): number {
  for (let i = open, depth = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  throw new Error(`unbalanced parentheses: ${text.slice(0, 80)}`);
}

/** An argument without its mode and default; OUT arguments are not part of what names a function. */
function argument(arg: string): string | null {
  const plain = arg.replace(/\s+(DEFAULT\s|:?=)[\s\S]*$/i, "").replace(/^(IN|INOUT|VARIADIC)\s+/i, "");
  return /^OUT\s/i.test(plain) ? null : typeName(plain);
}

export type SqlFunction = { name: string; args: string[]; definition: string };

/** `definition` is all of the function that pg_dump keeps: arguments, return type, attributes and the body word for word. */
function created(statement: string): SqlFunction | null {
  const head = /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w."]+)\s*\(/i.exec(statement);
  if (!head) return null;
  const open = head[0].length - 1;
  const close = closing(statement, open);
  const after = statement.slice(close + 1);
  // AS $$…$$, AS '…', or an SQL-standard `RETURN …` to the end (a BEGIN ATOMIC body is not read: it throws below)
  const body = /\bAS\s+(\$(?:[A-Za-z_]\w*)?\$)([\s\S]*?)\1|\bAS\s+'((?:''|[^'])*)'|\b(RETURN\s[\s\S]*)$/i.exec(after);
  if (!body) throw new Error(`no body read for function ${head[1]}`);
  const rest = typeName(`${after.slice(0, body.index)} ${after.slice(body.index + body[0].length)}`);
  const returns = /\breturns\s+(.*?)(?=\s+(?:language|immutable|stable|volatile|strict|security|set|parallel|cost|rows|leakproof|called|window)\b|$)/.exec(rest)?.[1] ?? "";
  const attributes = rest.match(/\blanguage\s+'?\w+'?|\bimmutable\b|\bstable\b|\bstrict\b|\breturns null on null input\b|\bsecurity definer\b|\bleakproof\b|\bparallel (?:safe|restricted)\b|\bset \w+ (?:=|to) (?:'[^']*'|[\w.]+(?:, ?[\w.]+)*)/g) ?? [];
  const args = topLevel(statement.slice(open + 1, close)).map(argument).filter((a) => a !== null);
  const definition = `(${args.join(", ")}) returns ${returns}; ${attributes.map((a) => a.replace(/'(\w+)'$/, "$1")).sort().join("; ")}\n${body[2] ?? body[3] ?? body[4]}`;
  return { name: bare(head[1]!), args, definition };
}

/** A DROP FUNCTION names types, with or without the argument names; without a list it takes the only function of that name. */
const takes = (fn: SqlFunction, args: string[] | null) =>
  args === null || (args.length === fn.args.length && args.every((a, i) => fn.args[i] === a || fn.args[i]!.endsWith(` ${a}`)));

/** The functions there are after running `texts` in order, keyed by `name(argument, …)`, each with the text it comes from. */
export function functionsAfter(texts: { from: string; sql: string }[]): Map<string, SqlFunction & { from: string }> {
  const functions = new Map<string, SqlFunction & { from: string }>();
  for (const { from, sql } of texts) {
    for (const statement of sqlStatements(sql)) {
      const fn = created(statement);
      if (fn) {
        // the same types with other argument names is the same function
        functions.set(`${fn.name}(${fn.args.map((a) => a.replace(/^[a-z_]\w* (?!(?:precision|varying|with|without)\b)/, "")).join(", ")})`, { ...fn, from });
        continue;
      }
      const drop = /^DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?$/i.exec(statement);
      for (const target of drop ? topLevel(drop[1]!) : []) {
        const open = target.indexOf("(");
        const name = bare(open < 0 ? target : target.slice(0, open));
        const args = open < 0 ? null : topLevel(target.slice(open + 1, closing(target, open))).map(argument).filter((a) => a !== null);
        for (const [key, have] of functions) if (have.name === name && takes(have, args)) functions.delete(key);
      }
    }
  }
  return functions;
}
