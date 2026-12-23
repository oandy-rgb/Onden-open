// @vitest-environment node
// Self-test of the allowlist guards: every detector is fed a violating sample (must be caught) and a legal
// one (must pass), and the baseline ratchet is run against a temp baseline file. Without this a detector
// that silently stopped matching would make the guard green forever.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareToBaseline, lowerBaseline, RATCHET_RULES, readBaseline } from "../../../../../scripts/allowlistLib.mjs";
import { cssViolations, definedProperties, legacyTokenUses, offStandardMediaWidths } from "./allowlist/css";
import { isControlSelector } from "../../../scripts/appearanceLook.mjs";
import { compareGroups, jsonGroups } from "../../../../../scripts/ratchetLib.mjs";
import { appStoreInlineSelectorUses, appStoreReachUses, appStoreWriteUses, editorScrollMarginUses, literalApiWriteUses, windowEventNames, focusStealUses, intrinsicElementUses, keyboardStateUses, platformGlobalUses, searchInputSites, storeNodeFindUses, viewportClampUses } from "./allowlist/detect";
import { ownerCovered } from "../../../../../scripts/entrypointsCatalog.mjs";
import { COLOR_DATA_OWNERS, CSS_EXEMPT, ELEMENT_OWNERS, FIXED_POSITION_OWNERS, FLOATING_PLACEMENT_OWNERS, inOwners, PLATFORM_OWNERS, SEARCH_FIELD_OWNERS, TOKEN_DEFINITION_EXEMPT, TOKEN_PREFIX_OWNERS, TS_COLOR_DATA_OWNERS } from "./allowlist/owners";
import { CSS_RULES, SHARED_LOOK_CSS_RULES } from "./allowlist/css";
import { TS_LOOK_RULES, TSX_LOOK_RULES } from "../../../scripts/appearanceLook.mjs";
import { frontendViolations } from "./allowlist/fileRules";
import { PLATFORM_GLOBALS } from "./allowlist/detect";

describe("platform globals", () => {
  const uses = (code: string) => platformGlobalUses("x.ts", code);
  it("catches bare use and use through window / globalThis", () => {
    expect(uses(`window.addEventListener("resize", f); document.title = "a"; localStorage.getItem("k");`)).toEqual(["window", "document", "localStorage"]);
    expect(uses(`const w = globalThis.crypto; window.history.back(); const m = window.matchMedia("(a)");`)).toEqual(["crypto", "history", "window", "matchMedia", "window"]);
    expect(uses(`new ResizeObserver(f); el.setPointerCapture(1);`)).toEqual(["ResizeObserver", "setPointerCapture"]);
  });
  it("ignores property names, declarations, types and the file's own variables", () => {
    expect(uses(`const o = { history: 1 }; o.history; const { location } = props; location.x; function f(document: D) { return document.a; }`)).toEqual([]);
    expect(uses(`let x: ResizeObserver | null; type T = typeof window; import { crypto } from "./c"; crypto.x();`)).toEqual([]);
    expect(uses(`// window.alert()\nconst s = "document.cookie";`)).toEqual([]);
  });
});

describe("native elements", () => {
  it("counts lowercase JSX tags of the listed names", () => {
    expect(intrinsicElementUses("x.tsx", `const a = <div><button onClick={f}>x</button><input /><a href="/">l</a><img src="x" /></div>;`)).toEqual(["button", "input", "a", "img"]);
  });
  it("lets components, other tags and plain objects through", () => {
    expect(intrinsicElementUses("x.tsx", `const a = <Button><span>x</span><Input /></Button>; const b = { button: 1 };`)).toEqual([]);
  });
});

describe("search boxes", () => {
  const sites = (code: string) => searchInputSites("x.tsx", code).map((s) => s.name);
  it("catches type=search, a search-wording placeholder, and a hand-drawn magnifier wrapper", () => {
    expect(sites(`const a = <TextField type="search" value={q} />;`)).toEqual(["search-input"]);
    expect(sites(`const a = <TextField placeholder={t("Find a tag")} />;`)).toEqual(["search-input"]);
    expect(sites(`const a = <input placeholder="搜尋筆記" />;`)).toEqual(["search-input"]);
    expect(sites(`const a = <label><Search size={14} /><TextField value={q} /></label>;`)).toEqual(["search-wrapper"]);
  });
  it("lets other fields, SearchField itself and a lone magnifier icon through", () => {
    expect(sites(`const a = <TextField type="email" placeholder={t("Name")} />; const b = <SearchField label={t("Search notes…")} value="" onValueChange={f} />;`)).toEqual([]);
    expect(sites(`const a = <button><Search size={14} /></button>; const b = <TextField value={q} />;`)).toEqual([]);
  });
});

describe("store node lookup by id", () => {
  const uses = (code: string) => storeNodeFindUses("x.ts", code);
  it("catches a linear find / some by id over the store's nodes", () => {
    expect(uses(`getAppState().data.nodes.find((n) => n.id === id); getAppState().data.nodes.some(node => id === node.id); s.data.nodes.find((n) => n.id === a && !n.deleted_at);`)).toBe(3);
  });
  it("catches the same lookup over a DataCtx's data and a variable named data", () => {
    expect(uses(`ctx.data.nodes.find((n) => n.id === id); data.nodes.some((n) => n.id === id); data.nodes.find((n) => n.id === id && n.node_type === "content");`)).toBe(3);
  });
  it("catches the same lookup over a local or parameter named nodes, and any .nodes", () => {
    expect(uses(`nodes.find((n) => n.id === id); props.nodes.some((n) => id === n.id); nodes!.find((n) => n.id === id && isNote(n)); site.nodes.filter((n) => n.id === id);`)).toBe(4);
  });
  it("catches an id → node Map built from nodes, and a WeakMap cache of id Maps", () => {
    expect(uses(`const a = new Map(nodes.map((n) => [n.id, n])); const b = new Map(data.nodes.map((node) => [node.id, node]));`)).toBe(2);
    expect(uses(`const cache = new WeakMap<object, Map<string, Row>>();`)).toBe(1);
  });
  it("lets other arrays, derived tables, other predicates and the shared index through", () => {
    expect(uses(`spaces.find((s) => s.id === id); tags.find((t) => t.id === id); ctx.data.nodes.find((n) => n.slug === x); data.nodes.some((n) => n.title === x); nodeOf(data, id); getNode(id); nodeIndexOf(nodes).get(id);`)).toBe(0);
    expect(uses(`new Map(nodes.map((n) => [n.id, n.title])); new Map(tags.map((t) => [t.id, t])); new Map(spaces.map((s) => [s.id, s])); new WeakMap<object, number>();`)).toBe(0);
    expect(uses(`nodes.filter((n) => pick(nodes, n.id) === n.id);`)).toBe(0);
  });
});

describe("whole-store reach (fe-app-store-reach)", () => {
  const uses = (code: string) => appStoreReachUses("x.ts", code);
  const imp = (names: string) => `import { ${names} } from "./lib/appStore";\n`;
  it("counts each whole-state entry, aliases and namespace use included", () => {
    expect(uses(imp("getAppState, useAppSelector, setAppState, setData, subscribeApp") + `getAppState(); useAppSelector((s) => s.online); setAppState({}); setData((d) => d); subscribeApp(f);`)).toBe(5);
    expect(uses(imp("useAppSelector as useSel") + `useSel((s) => s.online);`)).toBe(1);
    expect(uses(`import * as store from "../lib/appStore";\nstore.getAppState(); store.addToast("x"); store.setData(f);`)).toBe(2);
  });
  it("lets the narrow entries through", () => {
    expect(uses(imp("addToast, getNode, useNode, setSelectedId, selectOverviewNodes, dismissToast") + `addToast("x"); getNode(a); useNode(a); setSelectedId(null); selectOverviewNodes(s);`)).toBe(0);
  });
  it("does not count a same-named thing from another module, nor the import itself", () => {
    expect(uses(`import { getAppState } from "./other";\ngetAppState();`)).toBe(0);
    expect(uses(imp("getAppState"))).toBe(0);
  });
  it("exempts lib/appStore.ts and lib/data/**, and fails a new file elsewhere", () => {
    const code = imp("getAppState") + `getAppState();`;
    const hit = (rel: string) => frontendViolations(rel, code).filter((v) => v.rule === "fe-app-store-reach").length;
    expect(hit("lib/appStore.ts")).toBe(0);
    expect(hit("lib/data/noteWriter.ts")).toBe(0);
    expect(hit("components/NewThing.tsx")).toBe(1);
    expect(hit("lib/newHelper.ts")).toBe(1);
  });
  it("is a ratchet rule: the baseline may list files, only downward", () => {
    expect(RATCHET_RULES.has("fe-app-store-reach")).toBe(true);
    const result = compareToBaseline("fe-app-store-reach", { "components/NewThing.tsx": 1 }, { what: "x" }, { "fe-app-store-reach": {} });
    expect(result.ok).toBe(false);
  });
});

describe("the narrower store rules read the same store imports as fe-app-store-reach", () => {
  const imp = (names: string) => `import { ${names} } from "./lib/appStore";\n`;
  it("inline selectors: only a function written in place counts", () => {
    expect(appStoreInlineSelectorUses("x.ts", imp("useAppSelector, selectCanvases") + `useAppSelector((s) => s.data.nodes); useAppSelector(function (s) { return s.online; }); useAppSelector(selectCanvases);`)).toBe(2);
    expect(appStoreInlineSelectorUses("x.ts", imp("useAppSelector as useSel") + `useSel((s) => s.online);`)).toBe(1);
    expect(appStoreInlineSelectorUses("x.ts", `import * as store from "../lib/appStore";\nstore.useAppSelector((s) => s.online);`)).toBe(1);
    expect(appStoreInlineSelectorUses("x.ts", `import { useAppSelector } from "./other";\nuseAppSelector((s) => s.a);`)).toBe(0);
  });
  it("store writes: setData and setAppState, not the DOM's dataTransfer.setData nor a local state setter", () => {
    expect(appStoreWriteUses("x.ts", imp("setData, setAppState, getAppState") + `setData((d) => d); setAppState({}); getAppState();`)).toBe(2);
    expect(appStoreWriteUses("x.ts", `const [data, setData] = useState(0); setData(1); e.dataTransfer.setData("text/plain", "a");`)).toBe(0);
  });
  it("literal /api writes: a path spelled in the caller, string or template", () => {
    expect(literalApiWriteUses("x.ts", `sendWrite("POST", "/api/spaces", { name }); sendWrite("DELETE", \`/api/spaces/\${id}\`);`)).toBe(2);
    expect(literalApiWriteUses("x.ts", `sendWrite("POST", cardPath(id)); sendWrite("POST", path); other("POST", "/api/x");`)).toBe(0);
  });
  it("window event names: a …EVENT constant or a literal handed to the event helpers; storage keys and class names are not events", () => {
    const code = `export const OPEN_X_EVENT = "onden:open-x"; const EVENT = "onden-open-y"; onWindow("onden-z", f); emitWindowEvent("onden:w"); window.addEventListener("resize", f); localStorage.getItem("onden.sidebarWidth"); const c = "onden-zen";`;
    expect(windowEventNames("x.ts", code)).toEqual(["onden:open-x", "onden-open-y", "onden-z", "onden:w"]);
  });
});

describe("floating placement", () => {
  const clamps = (code: string) => viewportClampUses("x.tsx", code);
  it("catches the clamp each hand-made popup used to write", () => {
    expect(clamps(`const x = Math.max(8, Math.min(popup.x, window.innerWidth - 328));`)).toBe(1);
    expect(clamps(`const y = Math.min(below, visibleViewportBottom() - height - 8);`)).toBe(1);
    expect(clamps(`const l = document.documentElement.clientWidth - w; const t = (innerHeight) - h;`)).toBe(2);
    expect(clamps(`const t = window.visualViewport.height - h; const u = visualViewport.height - h;`)).toBe(2);
  });
  it("lets measuring an element, and plain reads of the window, through", () => {
    expect(clamps(`const budget = group.clientWidth - padding; const w = window.innerWidth; const narrow = window.innerWidth < 600;`)).toBe(0);
    expect(clamps(`const x = rect.right - window.innerWidth;`)).toBe(0);
  });
});

describe("css", () => {
  const rules = (css: string) => cssViolations(css).map((v) => v.rule);
  it("catches literals the tokens exist for", () => {
    expect(rules(`a { color: #fff; }`)).toEqual(["css-color"]);
    expect(rules(`a { background: rgba(0,0,0,.4); }`)).toEqual(["css-color"]);
    expect(rules(`a { border: 1px solid red; }`)).toEqual(["css-color", "css-border-width"]);
    expect(rules(`a { --brand: #123456; }`)).toEqual(["css-color"]);
    expect(rules(`a { color: var(--fg, #fff); }`)).toEqual(["css-color"]);
    expect(rules(`a { border-radius: 4px; }`)).toEqual(["css-radius"]);
    expect(rules(`a { border-top-left-radius: 50%; }`)).toEqual(["css-radius"]);
    expect(rules(`a { box-shadow: 0 1px 2px var(--c); }`)).toEqual(["css-shadow"]);
    expect(rules(`a { z-index: 10; }`)).toEqual(["css-z-index"]);
    expect(rules(`a { font-size: 14px; }`)).toEqual(["css-font-size"]);
    expect(rules(`a { position: fixed; }`)).toEqual(["css-position-fixed"]);
  });
  it("lets token references and neutral values through", () => {
    expect(rules(`a { color: var(--fg); background: var(--bg-2); border: var(--ac-border-thin) solid var(--border); fill: currentColor; }`)).toEqual([]);
    expect(rules(`a { border-radius: var(--radius-md); box-shadow: var(--shadow-1); z-index: var(--z-modal); font-size: var(--text-sm); }`)).toEqual([]);
    expect(rules(`a { border-radius: 0; box-shadow: none; z-index: 0; font-size: inherit; border-radius: var(--r) var(--r) 0 0; position: sticky; }`)).toEqual([]);
    expect(rules(`a { font-size: 0.85em; } b { font-size: 120%; }`)).toEqual([]);
    expect(rules(`a { font-size: 0.85rem; } b { font-size: 0.9em 1px; }`)).toEqual(["css-font-size", "css-font-size"]);
    expect(rules(`a { width: 600px; content: "red"; }`)).toEqual([]);
  });
  it("allows only the three breakpoints in @media widths", () => {
    expect(offStandardMediaWidths("(max-width: 600px)")).toEqual([]);
    expect(offStandardMediaWidths("(min-width: 900px) and (max-width: 1280px)")).toEqual([]);
    expect(offStandardMediaWidths("(width >= 900px)")).toEqual([]);
    expect(offStandardMediaWidths("(prefers-color-scheme: dark)")).toEqual([]);
    expect(offStandardMediaWidths("(min-height: 700px)")).toEqual([]);
    expect(offStandardMediaWidths("(max-width: 768px)")).toEqual(["768px"]);
    expect(offStandardMediaWidths("(min-width: 601px) and (max-width: 1024px)")).toEqual(["601px", "1024px"]);
    expect(offStandardMediaWidths("(600px <= width <= 800px)")).toEqual(["800px"]);
    expect(rules(`@media (max-width: 700px) { a { color: var(--fg); } }`)).toEqual(["css-media-width"]);
    expect(rules(`@media (max-width: 600px) { a { color: var(--fg); } }`)).toEqual([]);
  });
  it("reads @container width conditions the same way, under their own rule", () => {
    expect(rules(`@container pane (max-width: 719px) { a { color: var(--fg); } }`)).toEqual(["css-container-width"]);
    expect(rules(`@container (min-width: 480px) and (max-width: 560px) { a { color: var(--fg); } }`)).toEqual(["css-container-width", "css-container-width"]);
    expect(rules(`@container pane (width > 1000px) { a { color: var(--fg); } }`)).toEqual(["css-container-width"]);
    expect(rules(`@container pane (max-width: 900px) { a { color: var(--fg); } }`)).toEqual([]);
    expect(rules(`.a { @container (max-width: 440px) { color: var(--fg); } }`)).toEqual(["css-container-width"]);
    expect(rules(`@container style(--x: 1) { a { color: var(--fg); } }`)).toEqual([]);
  });
});

// The look kinds (docs/agents/appearance-rules.md): each rule gets a sample that must fail and one that must pass, run through
// frontendViolations (the same entry the guard and the edit hook use), so a detector that stops matching cannot stay green.
describe("look kinds: spacing, type, border, opacity, motion, control height, width, focus, icons", () => {
  const css = (code: string) => frontendViolations("components/X.css", code).map((v) => v.rule);
  const tsx = (code: string) => frontendViolations("components/X.tsx", code).map((v) => v.rule);
  const FAIL: [string, string][] = [
    ["fe-css-spacing", `a { padding: 6px 10px; }`],
    ["fe-css-spacing", `a { margin-inline-start: -4px; }`],
    ["fe-css-spacing", `a { gap: 12px; }`],
    ["fe-css-line-height", `a { line-height: 1.45; }`],
    ["fe-css-font-weight", `a { font-weight: 600; }`],
    ["fe-css-font-weight", `a { font-weight: bold; }`],
    ["fe-css-letter-spacing", `a { letter-spacing: 0.02em; }`],
    ["fe-css-font-family", `a { font-family: "Fraunces", serif; }`],
    ["fe-css-border-width", `a { border: 1px solid var(--ac-line); }`],
    ["fe-css-border-width", `a { border-bottom-width: 2px; }`],
    ["fe-css-opacity", `a { opacity: 0.65; }`],
    ["fe-css-duration", `a { transition: opacity 0.2s var(--onden-motion-ease); }`],
    ["fe-css-duration", `a { animation-duration: 150ms; }`],
    ["fe-css-easing", `a { transition: opacity var(--onden-motion-fast) ease-out; }`],
    ["fe-css-easing", `a { transition-timing-function: cubic-bezier(0.2, 0, 0, 1); }`],
    ["fe-css-control-height", `.ui-btn { height: 36px; }`],
    ["fe-css-control-height", `input[type="text"] { min-height: 2.5rem; }`],
    ["fe-css-max-width", `a { max-width: 560px; }`],
    ["fe-css-max-width", `a { max-width: 65ch; }`],
    ["fe-css-focus-ring", `a:focus-visible { outline: 2px solid var(--ac-focus); }`],
    ["fe-css-focus-ring", `a { outline-offset: 3px; }`],
    ["fe-css-focus-ring", `a:focus { box-shadow: 0 0 0 3px var(--ac-ring); }`],
    // 選取與滑過：各角色只有一種樣子；選取不能長得和滑過一樣
    ["fe-css-state-look", `.row.active { background: var(--ac-overlay-hover); }`],
    ["fe-css-state-look", `.row[aria-selected="true"] { background: color-mix(in srgb, var(--ac-accent) 14%, transparent); }`],
    ["fe-css-state-look", `.chip[aria-pressed="true"] { background: var(--ac-accent-soft); }`],
    ["fe-css-state-look", `.seg[aria-checked="true"] { background: var(--ac-overlay-selected); }`],
    ["fe-css-state-look", `.row:hover { background: var(--ac-accent-soft); }`],
    ["fe-css-state-look", `.row.active, .row:hover { background: var(--ac-overlay-hover); }`],
    ["fe-css-state-look", `.row:hover:not(:disabled, .active), .row.active { background: var(--ac-overlay-hover); }`],
  ];
  const PASS: string[] = [
    `.btn:hover:not(:disabled, [aria-pressed="true"], :is(.active, .current)) { background: var(--ac-overlay-hover); }`,
    `a { padding: var(--ac-space-4) var(--ac-space-5); margin: 0 auto; gap: 0; margin-top: auto; }`,
    `a { line-height: var(--ac-lh-ui); } b { line-height: normal; } c { line-height: inherit; }`,
    `a { font-weight: var(--ac-fw-bold); } @font-face { font-family: "X"; font-weight: 100 900; }`,
    `a { letter-spacing: var(--onden-tracking-tight); } b { letter-spacing: 0; } c { letter-spacing: normal; }`,
    `a { font-family: var(--ac-font-ui); } b { font-family: inherit; }`,
    `a { border: var(--ac-border-thin) solid var(--ac-line); } b { border: 0; } c { border-bottom: none; } d { border-radius: var(--ac-radius-md); }`,
    `a { opacity: 0; } b { opacity: 1; } c { opacity: var(--ac-opacity-disabled); }`,
    `a { transition: opacity var(--onden-motion-fast) var(--onden-motion-ease); } b { animation: spin 1s linear infinite; } c { transition: none; }`,
    `.ui-btn { height: var(--ac-control-md); min-height: var(--ac-tap); } .card { height: 36px; } .ui-btn::after { height: 3px; } .toolbar-row { height: 30px; }`,
    `a { max-width: var(--ac-prose-max); } b { max-width: 100%; } c { max-width: 90vw; } d { max-width: none; }`,
    `.row.active { background: var(--ac-selected); } .row.active:hover { background: var(--ac-selected); } .row:hover { background: var(--ac-overlay-hover); } .row:hover:not(.active) { background: var(--ac-overlay-hover); }`,
    `.chip[aria-pressed="true"] { background: var(--ac-accent); color: var(--ac-accent-ink); } .tab--active { box-shadow: var(--ac-bar-bottom); } .card--selected { box-shadow: var(--ac-shadow-card-selected); }`,
    `.row:hover .icon { background: var(--ac-accent-soft); } .row.active .bar { background: var(--ac-accent); } .row.active::before { background: var(--ac-accent); } .row.active { border-color: var(--ac-accent); }`,
    `a:focus-visible { outline: var(--ac-focus-outline); outline-offset: var(--ac-focus-offset); } b:focus { box-shadow: var(--ac-focus-ring); } c:focus { outline: none; } d { box-shadow: var(--ac-ring); }`,
  ];
  it.each(FAIL)("%s catches a raw literal: %s", (rule, code) => {
    expect(css(code)).toContain(rule);
  });
  it("lets tokens, keywords and the cases each rule leaves out through", () => {
    for (const code of PASS) expect(css(code), code).toEqual([]);
  });
  it("counts one violation per declaration, whatever number of raw values it holds", () => {
    expect(css(`a { padding: 6px 10px 3px 1px; }`)).toEqual(["fe-css-spacing"]);
  });
  it("what counts as a control for the height rule: elements, roles and class words, not their containers or pseudo-elements", () => {
    for (const yes of ["button", "input.big", ".ui-btn", ".view-tab", ".tag-chip:hover", "[role=\"tab\"]", ".panel .search-field", ".x-toggle, .y"]) expect(isControlSelector(yes), yes).toBe(true);
    for (const no of [".card", ".toolbar-row", ".btn-group", ".tab-bar", ".ui-btn::before", ".modal-header", "div.title"]) expect(isControlSelector(no), no).toBe(false);
  });
  it("known misjudgements of the control heuristic, and the one way to excuse a declaration (with a reason)", () => {
    // a container whose name looks like a control is counted; a control with a plain name is missed (documented in appearance-rules.md §4.11)
    expect(css(`.chip-cloud { height: 120px; }`)).toEqual(["fe-css-control-height"]);
    expect(css(`.cta { height: 40px; }`)).toEqual([]);
    expect(css(`.chip-cloud {\n  /* appearance-ok css-control-height: a cloud of chips, not a control */\n  height: 120px;\n}`)).toEqual([]);
    // the excuse is for one rule on the declaration after it; without a reason, or for another rule, it excuses nothing
    expect(css(`.chip-cloud {\n  /* appearance-ok css-control-height */\n  height: 120px;\n}`)).toEqual(["fe-css-control-height"]);
    expect(css(`.chip-cloud {\n  /* appearance-ok css-control-height: a cloud of chips, not a control */\n  height: 120px;\n  min-height: 100px;\n}`)).toEqual(["fe-css-control-height"]);
    // The frame shadows of an opened surface: a stylesheet outside components/ui may not paint them.
    expect(css(`a { box-shadow: var(--ac-shadow-float); }`)).toEqual(["fe-css-surface-frame"]);
    expect(css(`a { box-shadow: var(--ac-shadow-modal) !important; }`)).toEqual(["fe-css-surface-frame"]);
    expect(css(`a { box-shadow: var(--ac-shadow-sheet); }`)).toEqual(["fe-css-surface-frame"]);
    expect(css(`a { box-shadow: var(--shadow); }`)).toEqual(["fe-css-surface-frame"]); // the alias of -modal
    expect(css(`a { box-shadow: var(--ac-shadow-sm); }`)).toEqual([]);
    expect(frontendViolations("components/ui/X.css", `a { box-shadow: var(--ac-shadow-float); }`)).toEqual([]);
    expect(css(`a { --lift: var(--ac-shadow-float); }`)).toEqual([]);
    expect(css(`a {\n  /* appearance-ok css-surface-frame: a round button, not a surface */\n  box-shadow: var(--ac-shadow-float);\n}`)).toEqual([]);
    expect(css(`a {\n  /* appearance-ok css-surface-frame */\n  box-shadow: var(--ac-shadow-float);\n}`)).toEqual(["fe-css-surface-frame"]);
    expect(css(`a {\n  /* appearance-ok css-opacity: dimmed by design */\n  padding: 6px;\n}`)).toEqual(["fe-css-spacing"]);
  });
  it("a selected look excused with a reason passes; without one it does not", () => {
    expect(css(`.mic.active {\n  /* appearance-ok fe-css-state-look: 錄音中是危險色的狀態 */\n  background: var(--ac-danger-soft);\n}`)).toEqual([]);
    expect(css(`.mic.active {\n  /* appearance-ok css-state-look */\n  background: var(--ac-danger-soft);\n}`)).toEqual(["fe-css-state-look"]);
  });
  it("icons: a size that is not 12/16/20/24 and a stroke that is not 1.5 fail, the levels do not", () => {
    const import_ = `import { Plus } from "lucide-react";\n`;
    expect(tsx(import_ + `const a = <Plus size={18} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(import_ + `const a = <Plus size="14" strokeWidth={2} />;`)).toEqual(["fe-icon-size", "fe-icon-stroke"]);
    expect(tsx(import_ + `const a = <Plus size={16} strokeWidth={1.5} />; const b = <Plus size={n} strokeWidth={w} />;`)).toEqual([]);
    expect(tsx(`const a = <Widget size={18} strokeWidth={2} />;`)).toEqual([]); // not an icon from lucide-react
  });
  it("icons that are not named from lucide-react: a component called ...Icon, a member .Icon, an alias of an icon, a LucideIcon-typed name; and every number of a ternary", () => {
    const lucide = `import { Plus, ChevronUp, ChevronDown, type LucideIcon } from "lucide-react";\n`;
    // a dynamic icon component is an icon by its name (Icon, ToolIcon, k.Icon, nav.notes.Icon), as the two files that pick it at run time have no import to read
    expect(tsx(`const a = <Icon size={14} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(`const a = <k.Icon size={13} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(`const a = <nav.notes.Icon size={18} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(`const a = <InkShapeIcon kind={k} size={15} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(`const a = <Icon size={14} strokeWidth={2} />;`)).toEqual(["fe-icon-size", "fe-icon-stroke"]);
    expect(tsx(`const a = <Icon size={16} />; const b = <k.Icon size={20} strokeWidth={1.5} />;`)).toEqual([]);
    // a local name bound to icons: a ternary of them, and a destructured pair whose type says LucideIcon
    expect(tsx(lucide + `const Chevron = open ? ChevronUp : ChevronDown; const a = <Chevron size={18} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(lucide + `function S({ ends }: { ends: readonly [LucideIcon, LucideIcon] }) { const [Low, High] = ends; return <Low size={14} />; }`)).toEqual(["fe-icon-size"]);
    expect(tsx(lucide + `const Chevron = open ? ChevronUp : ChevronDown; const a = <Chevron size={16} />;`)).toEqual([]);
    // a number inside an expression counts; each branch is judged alone
    expect(tsx(`const a = <Icon size={x ? 18 : 15} />;`)).toEqual(["fe-icon-size", "fe-icon-size"]);
    expect(tsx(lucide + `const a = <Plus size={x ? 16 : 18} />;`)).toEqual(["fe-icon-size"]);
    expect(tsx(`const a = <Icon size={x ? 16 : 20} />;`)).toEqual([]);
    expect(tsx(`const a = <Icon size={x ? 16 : y} />; const b = <Icon size={n} />;`)).toEqual([]); // a variable is for the census
    // not an icon: a name that is not an icon, whatever its size
    expect(tsx(`const a = <Background size={1} />; const b = <Widget size={18} />; const c = <Avatar size={x ? 18 : 15} />;`)).toEqual([]);
  });
  it("every rule of the shared detector is a rule of the guard, has a baseline slot, and a catalog entry that says what to use", () => {
    for (const rule of SHARED_LOOK_CSS_RULES) expect(CSS_RULES as readonly string[]).toContain(rule);
    const rules = [...SHARED_LOOK_CSS_RULES, ...TSX_LOOK_RULES].map((r) => `fe-${r}`);
    const baseline = readBaseline();
    for (const rule of rules) {
      // A kind still being cleared counts per file (RATCHET_RULES); one cleared to 0 leaves the set and is strict
      // (docs/agents/appearance-rules.md §三): out of the set only with an empty baseline.
      const cleared = Object.keys(baseline[rule] ?? {}).length === 0;
      expect(RATCHET_RULES.has(rule) || cleared, `${rule} in RATCHET_RULES, or cleared to an empty baseline`).toBe(true);
      const result = compareToBaseline(rule, { "x.css": 1 }, { what: "x" }, { [rule]: {} });
      expect(result.errors[0], rule).toContain("請用：");
    }
  });
  it("the rules of styles written in TS are the CSS rules by the same kinds, each with a baseline slot and a catalog hint", () => {
    const baseline = readBaseline();
    for (const rule of TS_LOOK_RULES.map((r) => `fe-${r}`)) {
      const cleared = Object.keys(baseline[rule] ?? {}).length === 0;
      expect(RATCHET_RULES.has(rule) || cleared, `${rule} in RATCHET_RULES, or cleared to an empty baseline`).toBe(true);
      expect(baseline[rule], `${rule} has a baseline slot`).toBeDefined();
      expect(compareToBaseline(rule, { "x.ts": 1 }, { what: "x" }, { [rule]: {} }).errors[0], rule).toContain("請用：");
    }
  });
  it("a grown count or a new file is refused, a smaller one is allowed (the ratchet of every new rule)", () => {
    const meta = { what: "a literal padding" };
    const base = { "fe-css-spacing": { "a.css": 3 } };
    expect(compareToBaseline("fe-css-spacing", { "a.css": 4 }, meta, base).ok).toBe(false);
    expect(compareToBaseline("fe-css-spacing", { "a.css": 3, "b.css": 1 }, meta, base).ok).toBe(false);
    expect(compareToBaseline("fe-css-spacing", { "a.css": 2 }, meta, base).ok).toBe(true);
  });
  it("the ratchet refuses a new name in a token list, and a bigger count in the baseline file, but not a new rule", () => {
    const groups = (value: unknown) => jsonGroups("scripts/x-baseline.json", JSON.stringify(value));
    const before = groups({ "fe-css-spacing": { "a.css": 3 }, colour: ["--a"] });
    expect(compareGroups(before, groups({ "fe-css-spacing": { "a.css": 4 }, colour: ["--a"] }))[0]).toContain("計數變大");
    expect(compareGroups(before, groups({ "fe-css-spacing": { "a.css": 3 }, colour: ["--a", "--b"] }))[0]).toContain("新增項目");
    expect(compareGroups(before, groups({ "fe-css-spacing": { "a.css": 3 }, colour: ["--a"], "fe-css-opacity": { "c.css": 9 } }))).toEqual([]);
  });
});

describe("css-legacy-token", () => {
  const prefixes = TOKEN_PREFIX_OWNERS.map((o) => o.pattern);
  const uses = (code: string, locals: string[] = []) => legacyTokenUses(code, prefixes, new Set(locals));
  it("catches the older colour aliases in CSS and in TSX strings", () => {
    expect(uses(`a { color: var(--accent); border: 1px solid var(--line); background: var(--onden-bg-surface); }`)).toEqual(["--accent", "--line", "--onden-bg-surface"]);
    expect(uses(`const c = "var(--onden-text-muted)"; const d = { color: "var( --muted )" };`)).toEqual(["--onden-text-muted", "--muted"]);
    expect(uses(`a { color: var(--onden-text-strong, #000); }`)).toEqual(["--onden-text-strong"]);
  });
  it("lets --ac-*, layers, non-colour tokens and the component's own properties through", () => {
    expect(uses(`a { color: var(--ac-muted); z-index: var(--z-popover); font-size: var(--onden-text-sm); padding: var(--ac-space-4); }`)).toEqual([]);
    expect(uses(`a { width: var(--onden-sidebar-width); color: var(--section-color); } /* var(--accent) in a comment */`, ["--section-color"])).toEqual([]);
    expect(uses(`a { color: var(--section-color); }`)).toEqual(["--section-color"]);
  });
  it("sees the names a source defines itself", () => {
    expect(definedProperties(`.a { --depth: 2; } const s = { "--sb-x": 1 } as CSSProperties; el.style.setProperty("--pk-y", "1");`)).toEqual(new Set(["--depth", "--sb-x", "--pk-y"]));
  });
});

describe("owners", () => {
  it("a folder owner covers its files, a file owner only itself", () => {
    expect(inOwners("lib/a/b.ts", ["lib/"])).toBe(true);
    expect(inOwners("library.ts", ["lib/"])).toBe(false);
    expect(inOwners("lib/uuid.ts", ["lib/uuid.ts"])).toBe(true);
    expect(inOwners("lib/uuid.tsx", ["lib/uuid.ts"])).toBe(false);
  });
});

describe("strict mode: the committed baseline is empty", () => {
  it("lists no file for any rule", () => {
    const listed = Object.entries(readBaseline()).filter(([rule]) => !RATCHET_RULES.has(rule)).flatMap(([rule, files]) => Object.keys(files as object).map((file) => `${rule}: ${file}`));
    expect(listed).toEqual([]);
  });
});

describe("baseline ratchet", () => {
  const meta = { what: "window", owner: "hooks/useX.ts" };
  const baseline = { r: { "a.ts": 2, "b.ts": 1 } };
  it("fails on a higher count or a new file, naming the file, the thing and the owner", () => {
    const up = compareToBaseline("r", { "a.ts": 3, "b.ts": 1 }, meta, baseline);
    expect(up.ok).toBe(false);
    expect(up.errors[0]).toContain("a.ts：這個檔不准用 window");
    expect(up.errors[0]).toContain("請改用 hooks/useX.ts");
    expect(compareToBaseline("r", { "a.ts": 2, "c.ts": 1 }, meta, baseline).errors[0]).toContain("c.ts");
  });
  it("a rule in the catalog says what to use instead: its need, entry, call example and place in the catalog doc", () => {
    const result = compareToBaseline("fe-native-element:button", { "x.tsx": 1 }, { what: "<button>" }, { "fe-native-element:button": {} });
    const message = result.errors[0]!;
    expect(message).toContain("x.tsx：這個檔不准用 <button>");
    expect(message).toContain("需求：要放按鈕");
    expect(message).toContain("components/ui/index.ts");
    expect(message).toContain('import { Button } from "./components/ui";');
    expect(message).toContain("docs/agents/entrypoints-catalog.md › 介面零件 › 要放按鈕");
  });
  it("passes an equal or lower count and says the baseline can come down", () => {
    expect(compareToBaseline("r", { "a.ts": 2, "b.ts": 1 }, meta, baseline)).toMatchObject({ ok: true, notes: [] });
    const down = compareToBaseline("r", { "a.ts": 1 }, meta, baseline);
    expect(down.ok).toBe(true);
    expect(down.notes.join()).toContain("可以降基準");
  });
  it("a rule without a baseline fails until it is created", () => {
    expect(compareToBaseline("missing", {}, meta, baseline).ok).toBe(false);
  });
  it("writing refuses any rise, lowers counts, drops zeros, and only creates a rule with init", () => {
    const file = join(mkdtempSync(join(tmpdir(), "allowlist-")), "baseline.json");
    writeFileSync(file, JSON.stringify(baseline));
    expect(() => lowerBaseline("r", { "a.ts": 3 }, "lower", file)).toThrow(/只准往下/);
    expect(() => lowerBaseline("r", { "c.ts": 1 }, "lower", file)).toThrow(/只准往下/);
    expect(() => lowerBaseline("new", { "a.ts": 1 }, "lower", file)).toThrow(/--init/);
    lowerBaseline("r", { "a.ts": 1, "b.ts": 0 }, "lower", file);
    expect(JSON.parse(readFileSync(file, "utf8")).r).toEqual({ "a.ts": 1 });
    lowerBaseline("new", { "a.ts": 4 }, "init", file);
    expect(JSON.parse(readFileSync(file, "utf8")).new).toEqual({ "a.ts": 4 });
    expect(() => lowerBaseline("new", { "a.ts": 5 }, "init", file)).toThrow(/只准往下/);
  });
});

// 例外只能是唯一入口本身：owners.ts 的每個 owner 都要被 catalog 某個入口涵蓋（該入口的 rules 含這條規則，
// 且入口檔案就是這個 owner、或落在這個 owner 資料夾內）。（TOKEN_PREFIX_OWNERS 是變數名稱樣式，不是檔案，不在此列。）
describe("every owner is a catalog entry", () => {
  const FE = "packages/frontend/src/";
  const cssRules = CSS_RULES.map((r) => `fe-${r}`);
  const uncovered = (owners: readonly string[], rules: string[]) => owners.filter((o) => !ownerCovered(o, rules, FE));
  const explain = (table: string, owners: string[]) =>
    owners.length === 0 ? "" : `${table}：${owners.join("、")} 不是唯一入口。例外只能是唯一入口本身，請改成走入口，或把它登記成 scripts/entrypoints.catalog.json 的入口（rules 要含這條規則）。`;
  it("platform globals", () => {
    const bad = PLATFORM_GLOBALS.flatMap((g) => uncovered(PLATFORM_OWNERS[g]!.owners, [`fe-platform-global:${g}`]).map((o) => `${g} → ${o}`));
    expect(explain("PLATFORM_OWNERS", bad)).toBe("");
  });
  it("native elements, fixed position, floating placement", () => {
    expect(explain("ELEMENT_OWNERS", uncovered(ELEMENT_OWNERS, [...["button", "input", "select", "textarea", "dialog", "a", "img"].map((t) => `fe-native-element:${t}`)]))).toBe("");
    expect(explain("FIXED_POSITION_OWNERS", uncovered(FIXED_POSITION_OWNERS, ["fe-css-position-fixed"]))).toBe("");
    expect(explain("FLOATING_PLACEMENT_OWNERS", uncovered(FLOATING_PLACEMENT_OWNERS, ["fe-floating-clamp"]))).toBe("");
    expect(explain("SEARCH_FIELD_OWNERS", uncovered(SEARCH_FIELD_OWNERS, ["fe-search-input"]))).toBe("");
  });
  it("stylesheets that define tokens or hold data colours", () => {
    expect(explain("CSS_EXEMPT", uncovered(Object.keys(CSS_EXEMPT), cssRules))).toBe("");
    expect(explain("COLOR_DATA_OWNERS", uncovered(Object.keys(COLOR_DATA_OWNERS), ["fe-css-color"]))).toBe("");
    expect(explain("TS_COLOR_DATA_OWNERS", uncovered(Object.keys(TS_COLOR_DATA_OWNERS), ["fe-ts-color"]))).toBe("");
    expect(explain("TOKEN_DEFINITION_EXEMPT", uncovered(TOKEN_DEFINITION_EXEMPT, ["fe-css-legacy-token"]))).toBe("");
  });
});

describe("the editor's keyboard owner (fe-keyboard-state, fe-editor-scroll-margin)", () => {
  const code = `import { useVirtualKeyboard } from "../hooks/useVirtualKeyboard";\nuseVirtualKeyboard(true);`;
  it("catches importing the keyboard state, by every spelling, and nothing else", () => {
    expect(keyboardStateUses("x.tsx", code)).toBe(1);
    expect(keyboardStateUses("x.tsx", `export { visibleViewportBottom } from "./useVirtualKeyboard";`)).toBe(1);
    expect(keyboardStateUses("x.tsx", `const m = await import("../hooks/useVirtualKeyboard");`)).toBe(1);
    expect(keyboardStateUses("x.tsx", `import { useEditorKeyboard } from "../hooks/useEditorKeyboard";`)).toBe(0);
  });
  it("catches EditorView.scrollMargins however it is used", () => {
    expect(editorScrollMarginUses("x.ts", `const e = EditorView.scrollMargins.of(() => ({ bottom: 8 }));`)).toBe(1);
    expect(editorScrollMarginUses("x.ts", `const { scrollMargins } = EditorView; view.state.facet(EditorView.scrollMargins);`)).toBe(1);
    expect(editorScrollMarginUses("x.ts", `EditorView.scrollIntoView(1, { y: "nearest" });`)).toBe(0);
  });
  it("lets only the owners through", () => {
    const hit = (rel: string, src: string, rule: string) => frontendViolations(rel, src).filter((v) => v.rule === rule).length;
    expect(hit("components/ui/Sheet.tsx", code, "fe-keyboard-state")).toBe(0);
    expect(hit("hooks/useEditorKeyboard.ts", code, "fe-keyboard-state")).toBe(0);
    expect(hit("components/MarkdownEditor.tsx", code, "fe-keyboard-state")).toBe(1);
    expect(hit("lib/newHelper.ts", code, "fe-keyboard-state")).toBe(1);
    const margins = `EditorView.scrollMargins.of(() => null);`;
    expect(hit("lib/editorKeyboard.ts", margins, "fe-editor-scroll-margin")).toBe(0);
    expect(hit("components/MarkdownEditor.tsx", margins, "fe-editor-scroll-margin")).toBe(1);
    expect(hit("lib/editorEndRoom.ts", margins, "fe-editor-scroll-margin")).toBe(1);
  });
});

describe("keeping the editor's focus (fe-focus-steal-guard)", () => {
  const hit = (rel: string, src: string) => frontendViolations(rel, src).filter((v) => v.rule === "fe-focus-steal-guard").length;
  it("catches a handler that only prevents the default, with or without one apply call, as attribute or property", () => {
    expect(focusStealUses("x.tsx", `<li onMouseDown={(e) => e.preventDefault()} />`)).toBe(1);
    expect(focusStealUses("x.tsx", `<li onMouseDown={(e) => { e.preventDefault(); pick(1); }} />`)).toBe(1);
    expect(focusStealUses("x.tsx", `<b onPointerDown={(e) => { if (e.target.tagName !== "TEXTAREA") e.preventDefault(); }} />`)).toBe(1);
    expect(focusStealUses("x.tsx", `const p = { onPointerDown: (e: Event) => e.preventDefault(), onClick };`)).toBe(1);
  });
  it("leaves gestures and the shared helper alone", () => {
    expect(focusStealUses("x.tsx", `<li onMouseDown={keepFocus} />`)).toBe(0);
    expect(focusStealUses("x.tsx", `<li onMouseDown={(e) => { keepFocus(e); pick(); }} />`)).toBe(0);
    expect(focusStealUses("x.tsx", `<d onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); capture(e); dragging.current = true; }} />`)).toBe(0);
    expect(focusStealUses("x.tsx", `<d onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.preventDefault()} />`)).toBe(0);
  });
  it("lets only components/ui and the editor's owner write one", () => {
    const code = `<li onMouseDown={(e) => e.preventDefault()} />`;
    expect(hit("components/ui/SearchField.tsx", code)).toBe(0);
    expect(hit("lib/editorKeyboard.ts", code)).toBe(0);
    expect(hit("components/MarkdownEditor.tsx", code)).toBe(1);
    expect(hit("modules/tasks/Row.tsx", code)).toBe(1);
  });
});

// Styles written as objects in .ts/.tsx (rule ids fe-ts-*): the same judgement as a stylesheet, fed through the same entry as the guard.
describe("styles written as objects in TS", () => {
  const ts = (code: string, rel = "lib/x.ts") => frontendViolations(rel, code).map((v) => v.rule).filter((r) => r.startsWith("fe-ts-"));
  const FAIL: [string, string, string][] = [
    ["CodeMirror theme: font size", "fe-ts-font-size", `EditorView.theme({ ".cm-x": { fontSize: "12.5px" } });`],
    ["CodeMirror baseTheme: padding", "fe-ts-spacing", `EditorView.baseTheme({ ".cm-x": { padding: "4px 8px" } });`],
    ["a number is px", "fe-ts-spacing", `EditorView.theme({ "&": { marginTop: 6 } });`],
    ["a nested selector", "fe-ts-radius", `EditorView.theme({ "&": { ".cm-x": { borderRadius: "3px" } } });`],
    ["a unitless line-height", "fe-ts-line-height", `EditorView.theme({ ".cm-x": { lineHeight: 1.65 } });`],
    ["a font family", "fe-ts-font-family", `EditorView.theme({ ".cm-x": { fontFamily: "ui-monospace, Menlo, monospace" } });`],
    ["a border width inside a shorthand", "fe-ts-border-width", `EditorView.theme({ ".cm-x": { border: "1.5px solid var(--ac-line)" } });`],
    ["an animation duration and easing", "fe-ts-duration", `EditorView.theme({ ".cm-x": { animation: "cm-flash 1s ease-out" } });`],
    ["an animation easing", "fe-ts-easing", `EditorView.theme({ ".cm-x": { animation: "cm-flash 1s ease-out" } });`],
    ["a control's height by selector", "fe-ts-control-height", `EditorView.theme({ ".cm-button": { height: "30px" } });`],
    ["a literal colour in a theme", "fe-ts-color", `EditorView.theme({ ".cm-x": { color: "#336699" } });`],
    ["HighlightStyle weight", "fe-ts-font-weight", `HighlightStyle.define([{ tag: tags.heading, fontWeight: 700 }]);`],
    ["JSX style", "fe-ts-spacing", `const a = <div style={{ padding: 10 }} />;`],
    ["JSX style, colour", "fe-ts-color", `const a = <div style={{ background: "white" }} />;`],
    ["JSX style, opacity", "fe-ts-opacity", `const a = <div style={{ opacity: 0.4 }} />;`],
    ["an xyflow handleStyle", "fe-ts-radius", `const a = <Handle handleStyle={{ borderRadius: "50px" }} />;`],
    ["an edge's style property", "fe-ts-color", `const e = { id: "a", style: { stroke: "#94a3b8" } };`],
    ["an object typed CSSProperties", "fe-ts-opacity", `const s: React.CSSProperties = { opacity: 0.5 };`],
    ["a function returning CSSProperties", "fe-ts-z-index", `function f(): CSSProperties { return { zIndex: 5 }; }`],
    ["a colour literal outside any style", "fe-ts-color", `export const DEFAULT = "#8a94a3";`],
    ["a functional colour literal outside any style", "fe-ts-color", `export const DEFAULT = "rgba(0, 0, 0, 0.4)";`],
    ["a template with a literal length", "fe-ts-spacing", "const a = <div style={{ padding: `${n}px 12px` }} />;"],
    ["either branch of a conditional", "fe-ts-opacity", `const a = <div style={{ opacity: on ? 1 : 0.35 }} />;`],
  ];
  it.each(FAIL)("%s is caught: %s", (_name, rule, code) => {
    expect(ts(code, "components/X.tsx")).toContain(rule);
  });
  it("lets tokens, keywords, custom properties, dynamic values and plain objects through", () => {
    const PASS = [
      `EditorView.theme({ ".cm-x": { padding: "var(--ac-space-2) var(--ac-space-4)", fontSize: "var(--ac-fs-sm)", color: "var(--ac-text)", lineHeight: "var(--ac-lh-ui)", borderRadius: "var(--ac-radius-md)" } });`,
      `EditorView.theme({ ".cm-x": { margin: 0, opacity: 1, fontFamily: "inherit", animation: "x 1s linear infinite", fontSize: "0.9em" } });`,
      `const a = <div style={{ "--depth": depth, width, height: h, padding: gap }} />;`,
      `const a = <div style={{ width: 240, height: 12, flex: 1 }} />;`,
      `const o = { padding: 10, fontSize: 12, color: someColor }; const t = "#heading"; const id = "#a1";`,
      `import x from "#fff-not-a-module"; const s: CSSProperties = { color: "var(--ac-text)" };`,
    ];
    for (const code of PASS) expect(ts(code, "components/X.tsx"), code).toEqual([]);
  });
  it("counts one violation per property and rule, however many literals it holds", () => {
    expect(ts(`EditorView.theme({ ".cm-x": { padding: "1px 2px 3px 4px" } });`)).toEqual(["fe-ts-spacing"]);
  });
  it("the control-height heuristic reads the theme's selector, as the stylesheet rule does", () => {
    expect(ts(`EditorView.theme({ ".cm-card": { height: "30px" } });`)).toEqual([]);
    expect(ts(`EditorView.theme({ ".cm-toggle": { minHeight: "2rem" } });`)).toEqual(["fe-ts-control-height"]);
  });
  it("a reasoned appearance-ok comment before the property excuses that rule only", () => {
    const body = (marker: string) => `EditorView.theme({ ".cm-x": {\n  ${marker}\n  padding: "4px", margin: "2px" } });`;
    expect(ts(body("/* appearance-ok ts-spacing: a fixed gutter the editor measures */"))).toEqual(["fe-ts-spacing"]); // margin is a second property in the same object: only the next one is covered
    expect(ts(`EditorView.theme({ ".cm-x": {\n  /* appearance-ok ts-spacing: a fixed gutter the editor measures */\n  padding: "4px",\n  /* appearance-ok ts-spacing: same gutter, other side */\n  margin: "2px" } });`)).toEqual([]);
    expect(ts(`EditorView.theme({ ".cm-x": {\n  /* appearance-ok ts-spacing */\n  padding: "4px" } });`)).toEqual(["fe-ts-spacing"]);
    expect(ts(`EditorView.theme({ ".cm-x": {\n  /* appearance-ok ts-opacity: dimmed by design */\n  padding: "4px" } });`)).toEqual(["fe-ts-spacing"]);
    expect(ts(`export const DEFAULT = /* appearance-ok ts-color: the default of a stored setting */ "#8a94a3";`)).toEqual([]);
  });
  it("owners: data colours and overlay primitives are skipped, nobody else", () => {
    expect(ts(`export const P = ["#112233"];`, "lib/ink/palette.ts")).toEqual([]);
    expect(ts(`export const P = ["#112233"];`, "modules/importers/new.ts")).toEqual([]);
    expect(ts(`export const P = ["#112233"];`, "lib/newPalette.ts")).toEqual(["fe-ts-color"]);
    expect(ts(`const a = <div style={{ position: "fixed" }} />;`, "components/ui/Sheet.tsx")).toEqual([]);
    expect(ts(`const a = <div style={{ position: "fixed" }} />;`, "components/X.tsx")).toEqual(["fe-ts-position-fixed"]);
    expect(ts(`const a = <div style={{ padding: 10 }} />;`, "components/siteFrame/Frame.tsx")).toEqual([]);
  });
  it("tests are not app code", () => {
    expect(ts(`const a = <div style={{ padding: 10 }} />;`, "components/X.test.tsx")).toEqual([]);
  });
});
