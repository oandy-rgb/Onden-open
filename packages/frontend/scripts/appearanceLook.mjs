// What the sources say about the LOOK of the app, per kind of value — the ONE detector behind both
//   · the allowlist guards  (src/test/guards/allowlist/css.ts, detect.ts: rules fe-css-spacing … fe-icon-stroke), and
//   · the style census      (e2e/style-census/static.mjs: the "written in the source" numbers).
// It is pure text in, findings out (postcss for CSS, the TypeScript parser for TSX); walking files and counting per
// file is the caller's job. Contract of every rule here, the same as fe-css-color / fe-css-radius: a RAW LITERAL
// where a token (or one of the allowed keywords) must be used. Levels and tokens: docs/agents/appearance-rules.md.
// What a static scan cannot see (computed values, em/calc() results, inherited sizes, styles injected by the editor
// or set in JS) is listed there under each kind as 「只能由普查看到」.
import postcss from "postcss";
import ts from "typescript";

/** @typedef {{ kind: string, rule: string, raw: string[] }} Look */

/** kind → the rule id (without the `fe-` prefix). A kind with several rules lists them all. */
export const LOOK_RULES = {
  spacing: ["css-spacing"],
  "line-height": ["css-line-height"],
  "font-weight": ["css-font-weight"],
  "letter-spacing": ["css-letter-spacing"],
  "font-family": ["css-font-family"],
  "border-width": ["css-border-width"],
  opacity: ["css-opacity"],
  "transition-ms": ["css-duration"],
  easing: ["css-easing"],
  "control-height": ["css-control-height"],
  "max-width": ["css-max-width"],
  "focus-ring": ["css-focus-ring"],
  "state-look": ["css-state-look"],
  "icon-size": ["icon-size"],
  "icon-stroke": ["icon-stroke"],
};
export const CSS_LOOK_RULES = Object.values(LOOK_RULES).flat().filter((r) => r.startsWith("css-"));
export const TSX_LOOK_RULES = ["icon-size", "icon-stroke"];

// ── surface frames ───────────────────────────────────────────────────────────────────────
/** The shadows that belong to a floating surface, a dialog and a bottom sheet: only components/ui may paint them. */
export const SURFACE_FRAME_SHADOWS = ["--ac-shadow-float", "--ac-shadow-modal", "--ac-shadow-sheet", "--shadow"]; // --shadow: theme-tokens.css' alias of -modal
/** Which of those shadows a `box-shadow` value reads (empty for other properties and values). Rule `css-surface-frame`. */
export function surfaceFrameShadows(prop, value) {
  if (prop.toLowerCase() !== "box-shadow") return [];
  return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]).filter((n) => SURFACE_FRAME_SHADOWS.includes(n));
}

// ── value helpers ─────────────────────────────────────────────────────────────────────────
/** `value` with every `var(…)` (fallbacks included, nesting balanced) replaced by a space. */
export function withoutVars(value) {
  let out = "";
  for (let i = 0; i < value.length; ) {
    if (value.startsWith("var(", i) && !/[\w-]/.test(value[i - 1] ?? " ")) {
      let depth = 0;
      let j = i + 3;
      for (; j < value.length; j++) {
        if (value[j] === "(") depth++;
        else if (value[j] === ")" && --depth === 0) break;
      }
      out += " ";
      i = j + 1;
    } else out += value[i++];
  }
  return out;
}
const withoutColours = (v) => v.replace(/(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\([^()]*(\([^()]*\)[^()]*)*\)/gi, " ").replace(/#[0-9a-f]{3,8}\b/gi, " ");
const clean = (value) => withoutVars(value.replace(/!important/i, "")).trim();

const UNIT = "px|rem|em|%|vw|vh|vmin|vmax|dvh|dvw|svh|svw|lvh|lvw|ch|ex|pt|pc|cm|mm|in|cqw|cqh";
const LENGTH = new RegExp(`(?<![\\w.#-])(-?\\d*\\.?\\d+)(${UNIT})(?![\\w%])`, "gi");
const BARE_NUMBER = /(?<![\w.#-])(-?\d*\.?\d+)(?![\w.%(-])/g;
const TIME = /(?<![\w.#-])(-?\d*\.?\d+)(ms|s)(?![\w])/gi;

/** Non-zero length literals of a cleaned value (`px`, `rem`, `%`…), optionally limited to some units. */
function lengths(v, units) {
  const out = [];
  for (const m of v.matchAll(LENGTH)) {
    if (Number(m[1]) === 0) continue;
    if (units && !units.includes(m[2].toLowerCase())) continue;
    out.push(`${m[1]}${m[2]}`);
  }
  return out;
}
const bareNumbers = (v) => [...v.matchAll(BARE_NUMBER)].map((m) => m[1]).filter((n) => Number(n) !== 0);

// ── which CSS properties belong to which kind ────────────────────────────────────────────
const SPACING = /^(padding|margin)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$|^(gap|row-gap|column-gap)$/;
const BORDER_WIDTH = /^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-width)?$/;
const MOTION_DURATION = /^(transition|transition-duration|animation|animation-duration)$/;
const MOTION_EASING = /^(transition|transition-timing-function|animation|animation-timing-function)$/;
const CONTROL_HEIGHT = /^(height|min-height|block-size|min-block-size)$/;
const MAX_WIDTH = /^(max-width|max-inline-size)$/;
const OUTLINE = /^(outline|outline-offset|outline-width|outline-style)$/;

const EASING_WORD = /(?<![\w-])(ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)(?![\w-])/gi;
const FOCUS_SELECTOR = /:focus(-visible|-within)?\b/;
const FOCUS_NAME = /focus/i;

/** Class / element names that make a rule a CONTROL (something a person presses, types in or picks from). */
const CONTROL_ELEMENTS = new Set(["button", "input", "select", "textarea", "summary"]);
const CONTROL_WORDS = new Set(["btn", "button", "input", "field", "select", "textarea", "tab", "chip", "toggle", "switch", "checkbox", "radio", "control", "menuitem", "pill", "stepper", "slider", "pressable"]);
/** A class with one of these words is a container of controls, not a control. */
const CONTAINER_WORDS = new Set(["bar", "panel", "list", "group", "wrap", "wrapper", "container", "row", "strip", "label", "text", "title", "header", "footer", "body", "content", "area", "section"]);
const CONTROL_ROLES = /\[\s*role\s*=\s*["']?(button|tab|menuitem|option|switch|checkbox|radio|combobox|textbox)\b/i;
const CONTROL_TYPES = /\[\s*type\s*=\s*["']?(button|submit|reset|text|search|email|password|number|checkbox|radio|url|tel|date)\b/i;

/** Whether ONE selector (no comma) ends in a control. Heuristic by name, on purpose: see appearance-rules.md §控制項高度. */
export function isControlSelector(selector) {
  for (const part of selector.split(",")) {
    if (part.includes("::")) continue; // ::before / ::after are not the control itself
    const last = part.trim().split(/\s*[>+~]\s*|\s+/).pop() ?? "";
    const compound = last.replace(/:[\w-]+(\([^)]*\))?/g, "");
    if (CONTROL_ROLES.test(compound) || CONTROL_TYPES.test(compound)) return true;
    const element = compound.match(/^[a-z][a-z0-9]*/i)?.[0]?.toLowerCase();
    if (element && CONTROL_ELEMENTS.has(element)) return true;
    for (const cls of compound.matchAll(/\.([\w-]+)/g)) {
      const words = cls[1].toLowerCase().split(/[-_]+/);
      if (words.some((w) => CONTAINER_WORDS.has(w))) continue;
      if (words.some((w) => CONTROL_WORDS.has(w))) return true;
    }
  }
  return false;
}

// ── 「選取」與「滑過」：每種角色只有一種樣子 ───────────────────────────────────────────────
// 角色與允許的值見 docs/agents/appearance-rules.md §4.19。偵測看規則的「元素本身」（選擇器最後一段、去掉 :not()／:has()
// 與偽元素），底色與陰影只准下面的 token；滑過與選取不准共用同一個樣子。
const STATE_SELECTOR = /\[aria-selected=["']?true|\[aria-current(?!=["']?false)|\[aria-pressed=["']?true|\[aria-checked=["']?true|\[data-state=["']?(active|on|checked)|\.is-(active|selected|current)(?![\w-])|\.[\w-]+--(active|selected|current)(?![\w-])|\.(active|selected|current)(?![\w-])/;
const STATE_KEYWORDS = new Set(["transparent", "none", "inherit", "initial", "unset", "revert", "currentcolor"]);
/** The ONE look a hover may have; a selected thing is never allowed this one (so the two cannot be told apart). */
export const HOVER_TOKENS = ["--ac-overlay-hover"];
/** Fills and marks a selected / pressed / current thing may have: list row, segmented choice, tab underline, content selection (card, swatch). */
export const STATE_TOKENS = ["--ac-selected", "--ac-accent", "--ac-bar-bottom", "--ac-shadow-card-selected", "--ac-shadow-swatch-chosen", "--ac-shadow-swatch-chosen-panel"];

/** "hover" | "state" | null for ONE selector (no comma): which role the element itself plays. */
export function stateRole(selector) {
  if (selector.includes("::")) return null;
  // What :not(), :is() … hold goes first: it may have spaces of its own, which are not between two elements.
  const outside = selector.replace(/:(not|has|is|where)\((?:[^()]|\([^()]*\))*\)/g, "");
  const bare = outside.trim().split(/\s*[>+~]\s*|\s+/).pop() ?? "";
  if (STATE_SELECTOR.test(bare)) return "state";
  return /:hover\b/.test(bare) ? "hover" : null;
}

/** The selectors of a list, cut at the commas between them: the ones inside `:not(a, b)` belong to one selector. */
const selectorsOf = (list) => {
  const parts = [""];
  let depth = 0;
  for (const c of list) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += c;
  }
  return parts;
};

/** What is wrong with this background / box-shadow on a hover or selected rule, or "" when it is allowed. */
export function stateLookViolation(selector, prop, value) {
  const roles = new Set(selectorsOf(selector).map(stateRole).filter(Boolean));
  if (!roles.size) return "";
  const v = value.replace(/!important/i, "").trim();
  const names = [...v.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
  const rest = withoutVars(v).replace(/[,\s/]+/g, " ").trim();
  const keywordsOnly = rest.split(" ").filter(Boolean).every((w) => STATE_KEYWORDS.has(w.toLowerCase()));
  for (const role of roles) {
    const allowed = role === "hover" ? HOVER_TOKENS : STATE_TOKENS;
    if (!keywordsOnly || names.some((n) => !allowed.includes(n))) return `${role === "hover" ? "hover" : "selected"}: ${prop}: ${v.replace(/\s+/g, " ").slice(0, 40)}`;
  }
  return "";
}

/**
 * The looks one declaration has, for every kind its property belongs to (an empty `raw` means "belongs to the kind,
 * and is written with tokens or allowed keywords"; the census counts those as token uses).
 * @param {string} prop @param {string} value
 * @param {{ selector?: string, inFontFace?: boolean }} [where] the rule's selector; whether it is an @font-face descriptor
 * @returns {Look[]}
 */
export function declarationLooks(prop, value, where = {}) {
  prop = prop.toLowerCase();
  if (prop.startsWith("--")) return [];
  const out = [];
  const add = (kind, rule, raw) => out.push({ kind, rule, raw });
  const v = clean(value);
  const keywords = /^(inherit|initial|unset|revert|revert-layer|none|auto|normal)?$/i;

  if (SPACING.test(prop)) add("spacing", "css-spacing", lengths(v));
  if (prop === "line-height") add("line-height", "css-line-height", keywords.test(v) ? [] : [...bareNumbers(v), ...lengths(v)]);
  if (prop === "font-weight" && !where.inFontFace) {
    add("font-weight", "css-font-weight", [...bareNumbers(v), ...(v.match(/\b(bold|bolder|lighter)\b/gi) ?? [])]);
  }
  if (prop === "letter-spacing") add("letter-spacing", "css-letter-spacing", lengths(v));
  if (prop === "font-family" && !where.inFontFace) {
    const first = v.split(",").map((s) => s.trim()).find(Boolean) ?? "";
    add("font-family", "css-font-family", keywords.test(first) ? [] : [first.replace(/["']/g, "").slice(0, 40)]);
  }
  if (BORDER_WIDTH.test(prop)) {
    const body = withoutColours(v);
    add("border-width", "css-border-width", [...lengths(body), ...(body.match(/\b(thin|medium|thick)\b/gi) ?? [])]);
  }
  if (prop === "opacity") add("opacity", "css-opacity", [...bareNumbers(v), ...lengths(v, ["%"])].filter((n) => !/^(0|1|100%)$/.test(n)));
  // A loop that never ends (spinner, progress) is not a transition between two states: no duration or easing rule.
  const looping = /\binfinite\b/i.test(v);
  if (MOTION_DURATION.test(prop)) {
    const times = [...v.matchAll(TIME)].filter((m) => Number(m[1]) !== 0).map((m) => `${m[1]}${m[2]}`);
    add("transition-ms", "css-duration", looping ? [] : times);
  }
  if (MOTION_EASING.test(prop)) {
    const FUNCTION = /(cubic-bezier|steps|linear)\([^()]*\)/gi;
    const functions = v.match(FUNCTION) ?? [];
    const words = [...v.replace(FUNCTION, " ").matchAll(EASING_WORD)].map((m) => m[1]);
    add("easing", "css-easing", looping ? [] : [...functions, ...words]);
  }
  if (CONTROL_HEIGHT.test(prop) && where.selector !== undefined && isControlSelector(where.selector)) {
    add("control-height", "css-control-height", lengths(v, ["px", "rem"]));
  }
  if (MAX_WIDTH.test(prop)) add("max-width", "css-max-width", lengths(v).filter((l) => !/(%|vw|vh|dvw|dvh|svw|svh|lvw|lvh|vmin|vmax|cqw|cqh)$/i.test(l)));
  if (OUTLINE.test(prop)) {
    add("focus-ring", "css-focus-ring", [...lengths(v), ...(v.match(/\b(solid|dashed|dotted|double|groove|ridge|inset|outset)\b/gi) ?? [])]);
  }
  if ((prop === "background" || prop === "background-color" || prop === "box-shadow") && where.selector !== undefined) {
    const bad = stateLookViolation(where.selector, prop, value);
    if (bad) add("state-look", "css-state-look", [bad]);
  }
  // A shadow used as the focus indicator must be the focus token, not a ring of its own.
  if (prop === "box-shadow" && where.selector !== undefined && FOCUS_SELECTOR.test(where.selector)) {
    const names = [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
    const isNone = /^\s*none\s*$/i.test(value);
    add("focus-ring", "css-focus-ring", isNone || names.some((n) => FOCUS_NAME.test(n)) ? [] : [value.trim().replace(/\s+/g, " ").slice(0, 40)]);
  }
  return out;
}

// ── the basic kinds: colour, radius, shadow, z-index, font-size, position ─────────────────
// One judgement for a (property, value) pair, whether it is written in a stylesheet or in a style object of a .ts/.tsx file.
const COLOR_FUNCTION = /(^|[^-\w])(#[0-9a-f]{3,8}\b|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\()/i;
const NAMED_COLOR = /\b(white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink|brown|cyan|magenta|navy|teal|lime|maroon|olive|aqua|fuchsia|gold|coral|crimson|indigo|violet|tomato|salmon|khaki|ivory|beige|tan|plum)\b/i;
const COLOR_PROPERTY = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left|block|inline)(-\w+)?-color|border-(top|right|bottom|left|block|inline)|border-color|outline|outline-color|fill|stroke|box-shadow|text-shadow|text-decoration|text-decoration-color|caret-color|accent-color|column-rule|column-rule-color|scrollbar-color|-webkit-text-fill-color|-webkit-tap-highlight-color)$/;
/** Words that mean "no value of my own": they add no new look. */
const NEUTRAL = new Set(["0", "none", "inherit", "initial", "unset", "revert", "auto", "normal", "/"]);
const RELATIVE_SIZE = /^\d*\.?\d+(em|%)$/;

/** A value made only of var(--token) references and neutral words. */
function tokenOnly(value) {
  const rest = value.replace(/var\(\s*--[\w-]+\s*(,[^)]*)?\)/g, " ").trim();
  return rest.split(/\s+/).filter(Boolean).every((word) => NEUTRAL.has(word));
}

/**
 * The basic rule a declaration breaks, or null: css-radius, css-shadow, css-z-index, css-font-size, css-position-fixed, css-color.
 * @param {string} prop @param {string} rawValue @returns {string | null}
 */
export function basicRule(prop, rawValue) {
  prop = prop.toLowerCase();
  const value = rawValue.replace(/\s*!important\s*$/i, "");
  if (/^(border(-\w+)*-radius)$/.test(prop)) return tokenOnly(value) ? null : "css-radius";
  if (prop === "box-shadow") return tokenOnly(value) ? null : "css-shadow";
  if (prop === "z-index") return tokenOnly(value) ? null : "css-z-index";
  // em/% sizes are relative to the surrounding text (inline code, sub/superscript), so they add no absolute size.
  if (prop === "font-size") return tokenOnly(value) || RELATIVE_SIZE.test(value.trim()) ? null : "css-font-size";
  if (prop === "position" && /^fixed$/i.test(value.trim())) return "css-position-fixed";
  const colorful = prop.startsWith("--") || COLOR_PROPERTY.test(prop);
  if (colorful) {
    // A literal color anywhere outside a var() fallback-free reference. `var(--x, #fff)` hides one in the fallback.
    if (COLOR_FUNCTION.test(value)) return "css-color";
    if (!prop.startsWith("--") && NAMED_COLOR.test(value.replace(/var\([^)]*\)/g, " "))) return "css-color";
  }
  return null;
}

/** The context of a postcss declaration: its rule's selector, whether it sits in @font-face. */
export function declarationContext(decl) {
  const parent = decl.parent;
  if (parent?.type === "atrule") return { inFontFace: /^font-face$/i.test(parent.name) };
  const selector = parent?.type === "rule" ? parent.selector : undefined;
  return { selector };
}

/**
 * The rules a declaration is excused from, by the comment(s) right before it:
 *   /* appearance-ok css-control-height: .chip-cloud is a container, not a control *\/
 * The reason is required (at least 6 characters); a marker without one excuses nothing. It is for the cases a heuristic gets
 * wrong (a container whose name looks like a control); it is visible in the diff, one declaration at a time.
 */
export function exemptedRules(decl) {
  const out = new Set();
  for (let prev = decl.prev(); prev?.type === "comment"; prev = prev.prev()) {
    const m = prev.text.match(/^\s*appearance-ok\s+(?:fe-)?(css-[\w-]+)\s*:\s*(\S[\s\S]{5,})$/);
    if (m) out.add(m[1]);
  }
  return out;
}

/** Every look of every declaration in a stylesheet: `{ line, prop, kind, rule, raw }` (raw may be empty = tokens/keywords only). */
export function stylesheetLooks(source, from = "style.css") {
  const out = [];
  postcss.parse(source, { from }).walkDecls((decl) => {
    for (const look of declarationLooks(decl.prop, decl.value, declarationContext(decl))) {
      out.push({ ...look, prop: decl.prop.toLowerCase(), line: decl.source?.start?.line ?? 0, usesToken: /var\(/.test(decl.value) });
    }
  });
  return out;
}

// ── TSX: icons ───────────────────────────────────────────────────────────────────────────
// No constant exists yet for icon sizes (lib/iconSize.ts comes with the first batch that moves icons), so until it does
// the rule's contract is "a number that is not one of the levels", not "any number": a new size={18} fails, size={16} is
// still allowed. The batch that adds the constant tightens it to "any number" and starts a new, smaller baseline.
export const ICON_SIZE_LEVELS = [12, 16, 20, 24];
export const ICON_STROKE_LEVELS = [1.5];

// What counts as an icon element. Judging by the lucide-react import alone misses every icon chosen at run time
// (`<Icon>`, `<k.Icon>`, `<ToolIcon>`, `<Chevron>`), so a tag is an icon when any of these holds:
//   1. its name is imported from "lucide-react" (`import { Plus, X as Close }`);
//   2. its last name segment is `Icon` or ends in `Icon` (`<Icon>`, `<row.Icon>`, `<nav.notes.Icon>`, `<InkShapeIcon>`);
//   3. it is a local bound to icons: `const Chevron = open ? ChevronDown : ChevronRight`, or a name typed `LucideIcon`,
//      or taken from one by destructuring (`const [Low, High] = ends` where `ends: readonly [LucideIcon, LucideIcon]`).
// A component that is none of these (`<Background size={1}>`, `<Widget size={18}>`) is left alone: `size` means other things there.

const isIdentifier = (n) => ts.isIdentifier(n);
/** Names imported from the icon library (`import { Plus, X as Close } from "lucide-react"`) → the local names. */
function importedIconNames(file) {
  const names = new Set();
  for (const st of file.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== "lucide-react") continue;
    const bindings = st.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) names.add(el.name.text);
  }
  return names;
}

const unwrap = (e) => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e);
/** The identifiers a value can be: `a`, `c ? a : b`, `a ?? b`. null when any other shape is in it. */
function valueIdentifiers(e) {
  e = unwrap(e);
  if (ts.isIdentifier(e)) return [e.text];
  if (ts.isConditionalExpression(e)) { const a = valueIdentifiers(e.whenTrue), b = valueIdentifiers(e.whenFalse); return a && b ? [...a, ...b] : null; }
  if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
    const a = valueIdentifiers(e.left), b = valueIdentifiers(e.right);
    return a && b ? [...a, ...b] : null;
  }
  return null;
}

/** Every local name in the file that stands for an icon component (rules 1 and 3 above). */
function iconNames(file) {
  const names = importedIconNames(file);
  const typed = new Set(); // names whose declared type says LucideIcon: `ends: readonly [LucideIcon, LucideIcon]`, `Icon: LucideIcon`
  const bindings = []; // { names, from } for `const A = <value>` (from = identifiers) and `const [A, B] = x` (from = [x])
  const collect = (node) => {
    if ((ts.isPropertySignature(node) || ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type && /\bLucideIcon\b/.test(node.type.getText(file))) {
      if (isIdentifier(node.name)) typed.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (isIdentifier(node.name)) { const from = valueIdentifiers(node.initializer); if (from) bindings.push({ names: [node.name.text], from, whole: true }); }
      else if (ts.isArrayBindingPattern(node.name) || ts.isObjectBindingPattern(node.name)) {
        const from = valueIdentifiers(node.initializer);
        const own = node.name.elements.filter((el) => ts.isBindingElement(el) && isIdentifier(el.name)).map((el) => el.name.text);
        if (from) bindings.push({ names: own, from, whole: false });
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  for (const n of typed) names.add(n);
  // a ternary of icons is an icon; a pair taken from something typed as icons is icons. Repeat until nothing is added (aliases of aliases).
  for (let grew = true; grew;) {
    grew = false;
    for (const b of bindings) {
      const fromIcons = b.whole ? b.from.every((n) => names.has(n)) : b.from.some((n) => typed.has(n) || names.has(n));
      if (fromIcons) for (const n of b.names) if (!names.has(n)) { names.add(n); grew = true; }
    }
  }
  return names;
}

/** The tag's last name segment: `Icon` of `<nav.notes.Icon>`; null for a tag with no plain name. */
function tagSegments(tag) {
  if (ts.isIdentifier(tag)) return [tag.text];
  if (ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.name)) { const head = tagSegments(tag.expression); return head && [...head, tag.name.text]; }
  return null;
}
function isIconTag(tag, icons) {
  const segs = tagSegments(tag);
  if (!segs) return false;
  const last = segs[segs.length - 1];
  return (segs.length === 1 && icons.has(last)) || /Icon$/.test(last);
}

const numberText = (e) => {
  if (ts.isNumericLiteral(e)) return e.text;
  if (ts.isStringLiteral(e) && /^-?\d*\.?\d+$/.test(e.text)) return e.text;
  return null;
};
/** Every number a value can be: `14`, `"14"`, `c ? 18 : 15`, `x ?? 16`, `c && 12`. Not a variable's value, which only the census sees. */
function literalNumbers(init) {
  if (!init) return [];
  const e0 = ts.isJsxExpression(init) ? init.expression : init;
  if (!e0) return [];
  const walk = (e) => {
    e = unwrap(e);
    const n = numberText(e);
    if (n !== null) return [n];
    if (ts.isConditionalExpression(e)) return [...walk(e.whenTrue), ...walk(e.whenFalse)];
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(e.operatorToken.kind)) return [...walk(e.left), ...walk(e.right)];
    return [];
  };
  return walk(e0);
}

/** `size={14}`, `size={x ? 18 : 15}` and `strokeWidth={2}` on an icon element: one `{ rule, line, raw, off }` per number; `off`: not one of the levels. */
export function iconLooks(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const icons = iconNames(file);
  const out = [];
  const visit = (node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isIconTag(node.tagName, icons)) {
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) continue;
        const rule = attr.name.text === "size" ? "icon-size" : attr.name.text === "strokeWidth" ? "icon-stroke" : null;
        if (!rule) continue;
        const levels = rule === "icon-size" ? ICON_SIZE_LEVELS : ICON_STROKE_LEVELS;
        for (const raw of literalNumbers(attr.initializer)) {
          out.push({ kind: rule, rule, raw: [raw], off: !levels.includes(Number(raw)), line: file.getLineAndCharacterOfPosition(attr.getStart(file)).line + 1 });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}


// ── TS / TSX: styles written as objects ──────────────────────────────────────────────────
// The same kinds, for the places a look is written in code instead of a stylesheet: CodeMirror's EditorView.theme /
// baseTheme and HighlightStyle.define, any `style` / `*Style` property or JSX attribute holding an object (React,
// @xyflow's style, handleStyle, defaultEdgeOptions.style …), and any object typed CSSProperties. Each property goes to
// declarationLooks / basicRule as (kebab-case name, value text); a number is px unless React leaves that property unitless.
// Rule ids are the CSS ones with `ts-` instead of `css-` (ts-spacing, ts-color …); a literal is excused by
//   /* appearance-ok ts-spacing: why */
// right before the property. A colour literal anywhere else in code (`const BG = "#fff"`) is ts-color too.
export const TS_LOOK_RULES = [...new Set([...CSS_LOOK_RULES, "css-color", "css-radius", "css-shadow", "css-z-index", "css-font-size", "css-position-fixed"])]
  .map((r) => r.replace(/^css-/, "ts-"));

const UNITLESS = new Set(["lineHeight", "fontWeight", "opacity", "zIndex", "flex", "flexGrow", "flexShrink", "order", "zoom", "strokeWidth", "strokeOpacity", "fillOpacity", "strokeMiterlimit", "strokeDashoffset", "scale", "aspectRatio", "tabSize", "columnCount", "gridRow", "gridColumn"]);
const STYLE_PROP_NAME = /^(style|[a-z]\w*Style|markerEnd|markerStart)$/;
const kebab = (name) => {
  const k = name.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
  return /^ms-/.test(k) ? "-" + k : k;
};
const keyName = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) ? name.text : null);
const isOneOf = (text, words) => words.includes(text);
const typeMentionsCss = (type, file) => !!type && /\bCSSProperties\b/.test(type.getText(file));

/** Every literal text a value can have: strings, numbers (px unless unitless), `${…}` parts replaced by a var(), both branches of `? :`. */
function valueTexts(expr, jsName) {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) expr = expr.expression;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [{ text: expr.text, node: expr }];
  if (ts.isNumericLiteral(expr)) return [{ text: UNITLESS.has(jsName) || Number(expr.text) === 0 ? expr.text : expr.text + "px", node: expr }];
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) {
    return [{ text: UNITLESS.has(jsName) ? "-" + expr.operand.text : "-" + expr.operand.text + "px", node: expr }];
  }
  if (ts.isTemplateExpression(expr)) return [{ text: expr.head.text + expr.templateSpans.map((s) => " var(--x) " + s.literal.text).join(""), node: expr }];
  if (ts.isConditionalExpression(expr)) return [...valueTexts(expr.whenTrue, jsName), ...valueTexts(expr.whenFalse, jsName)];
  return [];
}

const marker = /appearance-ok\s+(ts-[\w-]+)\s*:\s*(\S[\s\S]{5,})$/;
/** The rules excused by the comments right before `node` (a reason of 6+ characters is required). */
function excusedRules(file, node) {
  const out = new Set();
  // The trivia before the node holds its comments, on lines of their own or in front of it on the same line.
  for (const m of file.text.slice(node.getFullStart(), node.getStart(file)).matchAll(/\/\*([\s\S]*?)\*\/|\/\/([^\n]*)/g)) {
    const found = (m[1] ?? m[2]).trim().match(marker);
    if (found) out.add(found[1]);
  }
  return out;
}

/**
 * Every look written as a style object (and every colour literal) in a .ts/.tsx source:
 * `{ kind, rule: "ts-…", raw, line, prop, excused }`, one per property and rule. `excused`: an appearance-ok comment covers it.
 * @param {string} path @param {string} source
 */
export function tsStyleLooks(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, /\.tsx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const consumed = new Set();
  const lineOf = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

  const property = (prop, selector) => {
    const jsName = keyName(prop.name);
    if (!jsName || jsName.startsWith("--")) return;
    const cssName = jsName.includes("-") ? jsName : kebab(jsName);
    const excused = excusedRules(file, prop);
    const seen = new Set();
    for (const { text, node } of valueTexts(prop.initializer, jsName)) {
      consumed.add(node);
      const basic = basicRule(cssName, text);
      const found = [...declarationLooks(cssName, text, { selector }).filter((l) => l.raw.length), ...(basic ? [{ kind: basic === "css-color" ? "colour" : basic.slice(4), rule: basic, raw: [text.trim().slice(0, 40)] }] : [])];
      for (const look of found) {
        const rule = look.rule.replace(/^css-/, "ts-");
        if (seen.has(rule)) continue;
        seen.add(rule);
        out.push({ kind: look.kind, rule, raw: look.raw, line: lineOf(prop), prop: cssName, excused: excused.has(rule) });
      }
    }
  };
  /** `nested`: the object maps selectors to style objects (a CodeMirror theme), not properties to values. */
  const walkStyle = (obj, selector, nested) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const init = ts.isParenthesizedExpression(prop.initializer) ? prop.initializer.expression : prop.initializer;
      if (ts.isObjectLiteralExpression(init)) {
        if (nested) walkStyle(init, keyName(prop.name) ?? selector, true);
        continue;
      }
      property(prop, selector);
    }
  };
  const asObject = (expr) => {
    while (expr && (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr))) expr = expr.expression;
    return expr && ts.isObjectLiteralExpression(expr) ? expr : null;
  };
  const returnedObjects = (fn) => {
    const body = fn.body;
    if (!body) return [];
    if (!ts.isBlock(body)) return [asObject(body)].filter(Boolean);
    const found = [];
    const scan = (n) => { if (ts.isFunctionLike(n)) return; if (ts.isReturnStatement(n) && n.expression) found.push(asObject(n.expression)); ts.forEachChild(n, scan); };
    ts.forEachChild(body, scan);
    return found.filter(Boolean);
  };
  const typedRecord = (obj) => { walkStyle(obj, undefined, false); for (const p of obj.properties) if (ts.isPropertyAssignment(p) && asObject(p.initializer)) walkStyle(asObject(p.initializer), undefined, false); };

  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
      const [owner, method] = [node.expression.expression.text, node.expression.name.text];
      if (owner === "EditorView" && isOneOf(method, ["theme", "baseTheme"]) && asObject(node.arguments[0])) walkStyle(asObject(node.arguments[0]), undefined, true);
      if (owner === "HighlightStyle" && method === "define" && node.arguments[0] && ts.isArrayLiteralExpression(node.arguments[0])) {
        for (const el of node.arguments[0].elements) if (asObject(el)) walkStyle(asObject(el), undefined, false);
      }
    }
    if (ts.isCallExpression(node) && node.typeArguments?.some((t) => typeMentionsCss(t, file))) {
      const fn = node.arguments[0];
      if (fn && ts.isFunctionLike(fn)) for (const o of returnedObjects(fn)) walkStyle(o, undefined, false);
    }
    if ((ts.isPropertyAssignment(node) || ts.isJsxAttribute(node)) && node.name && STYLE_PROP_NAME.test(ts.isJsxAttribute(node) ? node.name.getText(file) : keyName(node.name) ?? "")) {
      const init = ts.isJsxAttribute(node) ? (node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : undefined) : node.initializer;
      const obj = asObject(init);
      if (obj) walkStyle(obj, undefined, false);
    }
    if (ts.isVariableDeclaration(node) && typeMentionsCss(node.type, file) && node.initializer) {
      const obj = asObject(node.initializer);
      if (obj) typedRecord(obj);
      else if (ts.isFunctionLike(node.initializer)) for (const o of returnedObjects(node.initializer)) walkStyle(o, undefined, false);
    }
    if ((ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) && typeMentionsCss(node.type, file) && asObject(node.expression)) walkStyle(asObject(node.expression), undefined, false);
    if (ts.isFunctionLike(node) && typeMentionsCss(node.type, file)) for (const o of returnedObjects(node)) walkStyle(o, undefined, false);
    ts.forEachChild(node, visit);
  };
  visit(file);

  // A colour literal outside any style property: a default colour, a palette entry, a stroke passed to a library.
  const COLOUR_LITERAL = /^\s*#[0-9a-f]{3,8}\s*$|(?<![\w-])(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color-mix)\(/i;
  const stringNodes = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !consumed.has(node) && COLOUR_LITERAL.test(node.text)) {
      let holder = node;
      while (holder.parent && !ts.isPropertyAssignment(holder) && !ts.isVariableStatement(holder) && !ts.isExpressionStatement(holder) && !ts.isReturnStatement(holder)) holder = holder.parent;
      const excused = excusedRules(file, node).has("ts-color") || excusedRules(file, holder).has("ts-color");
      out.push({ kind: "colour", rule: "ts-color", raw: [node.text.trim().slice(0, 40)], line: lineOf(node), prop: "(literal)", excused });
    }
    ts.forEachChild(node, stringNodes);
  };
  stringNodes(file);
  return out;
}
