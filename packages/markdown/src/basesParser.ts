// F3.2 — Obsidian-Bases-spec YAML parser (MVP subset).
//
// Parses the YAML body of a base node into a BaseSpec AST. Scope for now:
//   - top-level `filters` (and: [], or: [], not: [], or single-string)
//   - top-level `views: [...]` each with type / name / order / filters /
//     limit / groupBy
//   - `formulas` / `properties` / `summaries` accepted but stored opaquely
//     (rendered later in F3.x — parsing them is YAGNI until eval needs them)
//
// Filter strings are kept as raw text strings here; basesEval.ts compiles
// + executes them against a node. That split keeps the parser pure (only
// JSON-like YAML decoding) and the eval layer testable in isolation.
//
// Why a hand-rolled mini YAML parser: js-yaml is 70+KB. The Bases dialect
// uses a strict subset (no anchors, no tags, no flow style for nested maps)
// that's small enough to write directly. Mirrors the rationale already
// documented in OndenQueryBlock.tsx for its own tiny query DSL.

export type FilterNode =
  | { kind: "leaf"; expr: string }
  | { kind: "and"; items: FilterNode[] }
  | { kind: "or"; items: FilterNode[] }
  | { kind: "not"; items: FilterNode[] }
  /** Something written where a condition goes that can't be read as one; `text` is what names it. */
  | { kind: "unsupported"; text: string };

export type ViewDef = {
  type: "table" | "cards" | "list" | "map";
  name?: string;
  limit?: number;
  groupBy?: { property: string; direction?: "ASC" | "DESC" };
  filters?: FilterNode;
  order?: string[];
  summaries?: Record<string, string>;
};

export type BaseSpec = {
  filters?: FilterNode;
  formulas?: Record<string, string>;
  properties?: Record<string, Record<string, unknown>>;
  summaries?: Record<string, string>;
  views: ViewDef[];
};

// ── YAML mini-decoder ──────────────────────────────────────────────────
// Indent-driven. Returns a plain JS value (object | array | scalar).
// Supports:
//   - block maps:  key: value  /  key:\n  child: ...
//   - block lists: - item                (also lists of maps via leading `- key: v`)
//   - scalars: number, bool, single/double-quoted strings, bare strings
//   - comments: `# …` (line-comment only)
// Does NOT support: anchors, references, flow style { } [ ], multi-line strings.

type Token = { indent: number; line: string };

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // Strip inline comments unless inside quotes — for the Bases subset,
    // quoted strings always end on the same line so we can use a simple
    // quote-aware scan.
    let inQuote: false | "'" | '"' = false;
    let cleaned = raw;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (!inQuote && (ch === "'" || ch === '"')) { inQuote = ch as "'" | '"'; continue; }
      if (inQuote && ch === inQuote) { inQuote = false; continue; }
      if (!inQuote && ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
        cleaned = raw.slice(0, i).trimEnd();
        break;
      }
    }
    // (A document marker says nothing.)
    if (!cleaned.trim() || cleaned.trim() === "---") continue;
    const match = /^(\s*)(.*)$/.exec(cleaned)!;
    out.push({ indent: match[1].length, line: match[2] });
  }
  return out;
}

function parseScalar(s: string): unknown {
  const t = s.trim();
  if (t === "") return "";
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null" || t === "~") return null;
  if (/^-?\d+$/.test(t)) return Number(t);
  if (/^-?\d+\.\d+$/.test(t)) return Number(t);
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  // YAML flow-style list: [a, b, c]. Used in Bases `order: [name, year]`.
  if (t.startsWith("[") && t.endsWith("]")) {
    const inner = t.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((item) => parseScalar(item.trim()));
  }
  return t;
}

/** A block's value. Every line of it is either read or added to `unread` (as written): none is skipped. */
function parseBlock(tokens: Token[], unread: string[]): unknown {
  const first = tokens[0];
  if (!first) return null;
  const isDash = (line: string) => line.startsWith("- ") || line === "-";
  /** The lines from `start` on that belong under a line at `indent`. `level`: a list at that very indent does too. */
  const under = (start: number, indent: number, level = false): Token[] => {
    let j = start;
    while (j < tokens.length && (tokens[j]!.indent > indent || (level && tokens[j]!.indent === indent && isDash(tokens[j]!.line)))) j++;
    return tokens.slice(start, j);
  };

  // List form: starts with `- `.
  if (isDash(first.line)) {
    const items: unknown[] = [];
    for (let i = 0; i < tokens.length;) {
      const { indent, line } = tokens[i]!;
      if (indent !== first.indent || !isDash(line)) { unread.push(line); i++; continue; }
      const inner = line.slice(2).trimStart();
      // If the dash-line is `- key: value` it's a map element whose first
      // key sits on the same line; subsequent keys (if any) are indented
      // further than the dash.
      if (colonSplitPoint(inner) >= 0) {
        // Parse `key: value`, at the indent it is written at, with the indented lines after it as one map.
        const nested = under(i + 1, indent);
        items.push(parseBlock([{ indent: indent + line.length - inner.length, line: inner }, ...nested], unread));
        i += 1 + nested.length;
      } else if (inner === "") {
        // `- ` on its own — the value is a nested block on next lines.
        const nested = under(i + 1, indent);
        items.push(parseBlock(nested, unread));
        i += 1 + nested.length;
      } else {
        items.push(parseScalar(inner));
        i++;
      }
    }
    return items;
  }

  // Map form: `key: value` or `key:` (with nested block).
  const out: Record<string, unknown> = {};
  for (let i = 0; i < tokens.length;) {
    const { indent, line } = tokens[i]!;
    const colonIdx = colonSplitPoint(line);
    if (indent !== first.indent || isDash(line) || colonIdx < 0) { unread.push(line); i++; continue; }
    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    // A key written twice: the first one stands and the second, with what is under it, is unread.
    const twice = Object.hasOwn(out, key);
    // `|` and `>` start a block of text: the lines under it are its value.
    const text = /^[|>][+-]?$/.test(rest);
    // A list may sit at its key's own indent (`and:` then `- x` under it).
    const next = tokens[i + 1];
    const nested = rest === "" ? under(i + 1, indent, next?.indent === indent && isDash(next.line)) : text ? under(i + 1, indent) : [];
    if (twice) unread.push(line, ...nested.map((t) => t.line));
    else if (text) out[key] = nested.map((t) => t.line).join(rest.startsWith(">") ? " " : "\n");
    else out[key] = rest === "" ? parseBlock(nested, unread) : parseScalar(rest);
    i += 1 + nested.length;
  }
  return out;
}

// Find the colon that delimits a YAML key:value, skipping colons inside
// quoted strings (the filter-expression strings frequently contain
// `key == "value"` shapes; we want the OUTER colon, not the inner ones).
function colonSplitPoint(line: string): number {
  let inQuote: false | "'" | '"' = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (!inQuote && (ch === "'" || ch === '"')) { inQuote = ch as "'" | '"'; continue; }
    if (inQuote && ch === inQuote) { inQuote = false; continue; }
    if (!inQuote && ch === ":") return i;
  }
  return -1;
}

/** The text's value; the lines that fit nowhere in it are added to `unread`. */
export function parseYaml(text: string, unread: string[] = []): unknown {
  return parseBlock(tokenize(text), unread);
}

// ── Filter tree decoder ────────────────────────────────────────────────

const unsupported = (text: string): FilterNode => ({ kind: "unsupported", text });

/** Every condition written comes out: one in a shape this reads no other way is `unsupported`, never dropped. */
function decodeFilter(input: unknown): FilterNode | undefined {
  if (input == null) return undefined;
  // Bare list under `filters` is implicit AND, per the Bases SKILL.md
  // examples that show `filters: - 'a' - 'b'` as AND.
  if (Array.isArray(input)) return { kind: "and", items: decodeFilters(input) };
  if (typeof input === "object") {
    const entries = Object.entries(input);
    const [op, value] = entries[0] ?? [];
    if (entries.length === 1 && (op === "and" || op === "or" || op === "not") && (value === null || Array.isArray(value))) {
      return { kind: op, items: decodeFilters(value ?? []) };
    }
    const named = entries.map((entry) => unsupported(asWritten(entry)));
    return named.length > 1 ? { kind: "and", items: named } : named[0];
  }
  return { kind: "leaf", expr: String(input) };
}

const decodeFilters = (items: unknown[]): FilterNode[] => items.map(decodeFilter).filter((f): f is FilterNode => f !== undefined);

function asWritten([key, value]: [string, unknown]): string {
  if (value === null) return key;
  return typeof value === "object" ? `${key}:` : `${key}: ${String(value)}`;
}

function decodeView(raw: unknown, index: number): ViewDef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const type = (obj.type ?? "table") as ViewDef["type"];
  if (!["table", "cards", "list", "map"].includes(type)) {
    // Fail-soft: one bad view shouldn't kill the whole base. Caller can
    // detect the dropped view by comparing spec.views.length to its YAML
    // source. Aligns with SKILL.md "Validate" workflow (warn, keep going).
     
    console.warn(`base view #${index}: unknown view type "${type}" — skipping`);
    return undefined;
  }
  const view: ViewDef = { type };
  if (typeof obj.name === "string") view.name = obj.name;
  if (typeof obj.limit === "number") view.limit = obj.limit;
  if (obj.groupBy && typeof obj.groupBy === "object") {
    const g = obj.groupBy as Record<string, unknown>;
    if (typeof g.property === "string") {
      view.groupBy = { property: g.property };
      if (g.direction === "ASC" || g.direction === "DESC") view.groupBy.direction = g.direction;
    }
  }
  const f = decodeFilter(obj.filters);
  if (f) view.filters = f;
  if (Array.isArray(obj.order)) view.order = (obj.order as unknown[]).filter((x): x is string => typeof x === "string");
  if (obj.summaries && typeof obj.summaries === "object") view.summaries = obj.summaries as Record<string, string>;
  return view;
}

export function parseBaseSpec(text: string): BaseSpec {
  const unread: string[] = [];
  const raw = parseYaml(text, unread);
  if (!raw || typeof raw !== "object") {
    return { views: [] };
  }
  const root = raw as Record<string, unknown>;
  const spec: BaseSpec = { views: [] };
  // A line that fits nowhere may have been a condition: it counts as one that can't be run, for every view.
  const globalFilter = decodeFilter(root.filters);
  const filters = [...(globalFilter ? [globalFilter] : []), ...unread.map(unsupported)];
  if (filters.length > 0) spec.filters = filters.length === 1 ? filters[0]! : { kind: "and", items: filters };
  if (root.formulas && typeof root.formulas === "object") spec.formulas = root.formulas as Record<string, string>;
  if (root.properties && typeof root.properties === "object") spec.properties = root.properties as Record<string, Record<string, unknown>>;
  if (root.summaries && typeof root.summaries === "object") spec.summaries = root.summaries as Record<string, string>;
  if (Array.isArray(root.views)) {
    root.views.forEach((v, i) => {
      const view = decodeView(v, i);
      if (view) spec.views.push(view);
    });
  }
  return spec;
}
