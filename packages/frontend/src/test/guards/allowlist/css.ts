// CSS detectors for the allowlist guards: what a stylesheet may say is a short list,
// everything else is a violation counted per file. postcss does the parsing (vite already
// depends on it); there is no stylelint because the rules here are per-file owners plus a
// ratchet, which stylelint cannot express without a second baseline mechanism.
import postcss, { type AtRule, type Declaration } from "postcss";
// The detector for the look kinds added 2026-11-17 (spacing … focus ring) is shared with the style census (e2e/style-census/static.mjs).
import { basicRule, CSS_LOOK_RULES, declarationContext, declarationLooks, exemptedRules, surfaceFrameShadows } from "../../../../scripts/appearanceLook.mjs";

export const CSS_RULES = [
  "css-color", "css-radius", "css-shadow", "css-z-index", "css-font-size", "css-media-width", "css-container-width", "css-position-fixed", "css-surface-frame",
  "css-spacing", "css-line-height", "css-font-weight", "css-letter-spacing", "css-font-family", "css-border-width", "css-opacity",
  "css-duration", "css-easing", "css-control-height", "css-max-width", "css-focus-ring", "css-state-look",
] as const;
export type CssRule = (typeof CSS_RULES)[number];
/** Look rules of the shared detector that must all be listed in CSS_RULES (checked by allowlistRules.guard.test.ts). */
export const SHARED_LOOK_CSS_RULES: readonly string[] = CSS_LOOK_RULES;

/** The widths a layout may switch at (owner decision): phone / tablet / desktop. */
export const MEDIA_WIDTHS_PX = [600, 900, 1280] as const;

const RULE_OF = (decl: Declaration): CssRule | null => basicRule(decl.prop, decl.value) as CssRule | null;

/** Widths used by width conditions of a @media or @container query that are not one of MEDIA_WIDTHS_PX (same reading for both). */
export function offStandardMediaWidths(params: string): string[] {
  const bad: string[] = [];
  // `(min-width: 600px)`, `(max-width: 40em)`, and range syntax `(width >= 600px)` / `(600px <= width)`.
  const conditions = params.match(/\((?:min-|max-)?width\s*(?::|[<>]=?)[^)]*\)|\([^)]*[<>]=?\s*width[^)]*\)/gi) ?? [];
  for (const cond of conditions) {
    for (const m of cond.matchAll(/(-?\d*\.?\d+)\s*(px|em|rem)/gi)) {
      const px = Number(m[1]) * (m[2]!.toLowerCase() === "px" ? 1 : 16);
      if (!MEDIA_WIDTHS_PX.includes(px as (typeof MEDIA_WIDTHS_PX)[number])) bad.push(`${m[1]}${m[2]}`);
    }
  }
  return bad;
}

/** Every violation in a stylesheet: `{ rule, line }`, one per declaration (or per off-standard media width). */
export function cssViolations(source: string, from = "style.css"): { rule: CssRule; line: number }[] {
  const out: { rule: CssRule; line: number }[] = [];
  const root = postcss.parse(source, { from });
  root.walkDecls((decl) => {
    const rule = RULE_OF(decl);
    if (rule) out.push({ rule, line: decl.source?.start?.line ?? 0 });
    // One violation per declaration and rule, however many raw values it holds (`padding: 6px 10px` is one).
    const excused = exemptedRules(decl);
    if (surfaceFrameShadows(decl.prop, decl.value).length && !excused.has("css-surface-frame")) out.push({ rule: "css-surface-frame", line: decl.source?.start?.line ?? 0 });
    for (const look of declarationLooks(decl.prop, decl.value, declarationContext(decl))) {
      if (look.raw.length && !excused.has(look.rule)) out.push({ rule: look.rule as CssRule, line: decl.source?.start?.line ?? 0 });
    }
  });
  // A container query measures a pane, card or dialog, not the window, so its scale is undecided: it has its own
  // rule (a ratchet) while @media stays strict.
  const widthRules = { media: "css-media-width", container: "css-container-width" } as const;
  for (const [atName, rule] of Object.entries(widthRules)) {
    root.walkAtRules(atName, (at: AtRule) => {
      for (const _ of offStandardMediaWidths(at.params)) out.push({ rule, line: at.source?.start?.line ?? 0 });
    });
  }
  return out;
}

// ── css-legacy-token: app styles read colours only through --ac-* ─────────────────────────
// A var(--x) is allowed when --x is a token prefix listed in TOKEN_PREFIX_OWNERS (owners.ts), or a
// custom property some stylesheet / inline style defines outside the token files (a component's own
// --depth, --section-color …). Anything else is one of the older colour aliases (--accent, --muted,
// --onden-text-muted …) that used to fan out of theme-tokens.css.
const VAR_REFERENCE = /var\(\s*(--[A-Za-z][\w-]*)/g;
const COMMENTS = /\/\*[\s\S]*?\*\//g;

/** The `--x` names a source defines itself: `--x: …` declarations and inline-style / setProperty keys. */
export function definedProperties(source: string): Set<string> {
  const out = new Set<string>();
  const code = source.replace(COMMENTS, " ");
  for (const m of code.matchAll(/(?<![\w-])(--[A-Za-z][\w-]*)\s*:/g)) out.add(m[1]!);
  for (const m of code.matchAll(/["'`](--[A-Za-z][\w-]*)["'`]\s*(?:as\s+[\w.]+\s*)?[\]:]/g)) out.add(m[1]!);
  for (const m of code.matchAll(/setProperty\(\s*["'`](--[A-Za-z][\w-]*)/g)) out.add(m[1]!);
  return out;
}

/** Every `var(--x)` whose --x is neither an allowed token prefix nor defined by the app itself. */
export function legacyTokenUses(source: string, allowedPrefixes: readonly RegExp[], localNames: ReadonlySet<string>): string[] {
  const code = source.replace(COMMENTS, " ").replace(/^\s*\/\/.*$/gm, " ");
  const out: string[] = [];
  for (const m of code.matchAll(VAR_REFERENCE)) {
    const name = m[1]!;
    if (allowedPrefixes.some((p) => p.test(name)) || localNames.has(name)) continue;
    out.push(name);
  }
  return out;
}
