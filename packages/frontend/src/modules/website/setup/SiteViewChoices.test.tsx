// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import SiteViewChoices, { type ViewChoices } from "./SiteViewChoices";

afterEach(cleanup);
const site = { accent: "#9c3a48", paper: "#f8f4ec" };

function Harness({ seen }: { seen: ViewChoices[] }) {
  const [value, setValue] = useState<ViewChoices>({});
  return <SiteViewChoices site={site} value={value} onChange={(next) => { seen.push(next); setValue(next); }} />;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("slide colours and list dates", () => {
  it("stores only the colour that was changed, and 「Follow the website」 takes it back", () => {
    const seen: ViewChoices[] = [];
    render(<Harness seen={seen} />);
    press("Own colours");
    expect(seen).toEqual([]);
    press("Custom");
    fireEvent.change(screen.getByLabelText("Accent colour"), { target: { value: "#2f6b4f" } });
    expect(seen.at(-1)).toEqual({ slides_colors: { accent: "#2f6b4f" } });
    press("Follow the website");
    expect(seen.at(-1)?.slides_colors).toBeUndefined();
  });

  it("changes the date place without touching the colours, and the default is not stored", () => {
    const seen: ViewChoices[] = [];
    render(<Harness seen={seen} />);
    press("Next line");
    expect(seen.at(-1)).toEqual({ list_date: "below" });
    press("Same line");
    expect(seen.at(-1)?.list_date).toBeUndefined();
  });
});
