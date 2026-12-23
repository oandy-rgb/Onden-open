import { describe, expect, it } from "vitest";
import { cleanAppLook, DEFAULT_APP_LOOK } from "./appLook.js";
import { defaultDesign, validateDesign } from "./designV3.js";
import { APP_COLOR_PRESETS, appTokens } from "./palette.js";
import { contrastRatio, pageVars, styleCss } from "./style.js";

const mine = { accent: "#9a5212", paper: "#faf4e8", font: "kai" } as const;

describe("the publisher's app look", () => {
  it("a bad colour or font falls back to the app's default, so nothing else can reach the CSS", () => {
    expect(cleanAppLook({ accent: "red;}body{display:none", paper: "#FAF4E8", font: "comic" }))
      .toEqual({ accent: DEFAULT_APP_LOOK.accent, paper: "#faf4e8", font: "serif" });
    expect(cleanAppLook({ accent: 5 })).toEqual(DEFAULT_APP_LOOK);
    for (const junk of [undefined, null, "x", 7]) expect(cleanAppLook(junk)).toBeUndefined();
    const css = styleCss(defaultDesign().style, "html", { look: cleanAppLook({ accent: "</style>", paper: "url(x)" }) });
    expect(css).not.toMatch(/url\(|<\//);
  });

  it("a design keeps a published look; one without stays without", () => {
    expect(validateDesign({ ...defaultDesign(), app_look: mine }).design.app_look).toEqual(mine);
    expect(validateDesign(defaultDesign()).design).not.toHaveProperty("app_look");
  });

  it("colours and fonts of a page come from the seeds; none saved means the app's default", () => {
    const vars = pageVars("light", { look: mine });
    const colors = appTokens(mine.accent, mine.paper, "light");
    expect(vars["--ac-accent"]).toBe(colors.accent);
    expect(vars["--s-bg"]).toBe(colors.bg);
    expect(vars["--s-font-b"]).toBe("var(--ac-font-kai), var(--ac-font-serif)");
    expect(vars["--s-font-h"]).toBe(vars["--s-font-b"]);
    expect(pageVars("light")["--ac-accent"]).toBe(appTokens(DEFAULT_APP_LOOK.accent, DEFAULT_APP_LOOK.paper, "light").accent);
  });

  it.each(APP_COLOR_PRESETS)("preset $id: every text colour a page uses reads on its ground, light and dark", ({ accent, paper }) => {
    for (const mode of ["light", "dark"] as const) {
      const v = pageVars("system", { mode, look: { accent, paper, font: "serif" } });
      // ink, the quiet lines, links and tags, the link chip, the sidebar's grey labels and current row
      for (const [fg, bg] of [["ink", "bg"], ["ink", "surface"], ["ink", "selected"], ["ink", "hover"], ["muted", "bg"], ["muted", "surface"], ["link", "bg"], ["ink", "accent-soft"]] as const) {
        expect(contrastRatio(v[`--ac-${fg}`]!, v[`--ac-${bg}`]!), `${mode} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
