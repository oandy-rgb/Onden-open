// @vitest-environment jsdom
// Settings › Features › Review says which tag's review settings count.
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { MODULE_SETTINGS } from "../modules";
import type { CustomSettingDef, SettingContext } from "../lib/settingsTypes";

describe("review settings note", () => {
  it("is on the review feature's page and says other tags' settings do nothing", async () => {
    const def = MODULE_SETTINGS.find((s) => s.moduleId === "review") as CustomSettingDef | undefined;
    expect(def?.id).toBe("review.tag_settings");
    const Note = def!.component;
    render(<Suspense fallback={null}><Note ctx={{} as SettingContext} /></Suspense>);
    expect(await screen.findByText(/These settings on any other tag do nothing\./)).toBeTruthy();
  });
});
