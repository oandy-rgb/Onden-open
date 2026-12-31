// A view never shows a field's internal name (updated_at, file.mtime…): an imported base's column heads and every other
// view go through fieldDisplayName (lib/builtInFieldLabels.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { BasesTable } from "../components/views/BasesTable";
import { fieldDisplayName } from "../lib/builtInFieldLabels";

describe("field names in views", () => {
  it("an imported base's built-in columns have names, its own properties keep theirs", () => {
    const { container } = render(<BasesTable rows={[]} view={{ type: "table", order: ["file.name", "file.mtime", "rating"] } as never} />);
    expect([...container.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Title", "Updated at", "rating"]);
  });

  it("names the built-in columns and leaves a person's own field as written", () => {
    const t = (s: string) => s;
    expect(fieldDisplayName("updated_at", t)).toBe("Updated at");
    expect(fieldDisplayName("file.ctime", t)).toBe("Created at");
    expect(fieldDisplayName("Rating", t)).toBe("Rating");
  });

  // The views' own files: a raw field variable as text or a tooltip is a leak of an internal name.
  it("no view file draws a field variable as text or as a tooltip", () => {
    const src = join(__dirname, "..");
    const files = ["components/views", "components/collections"]
      .flatMap((dir) => readdirSync(join(src, dir)).filter((name) => /\.tsx$/.test(name)).map((name) => join(src, dir, name)));
    const leaks = files.flatMap((file) => readFileSync(file, "utf8").split("\n").flatMap((line, i) =>
      /(>\s*\{(f|field|key|col|column|groupField)\}\s*<|title=\{(f|field|key|col|column|groupField)\})/.test(line) ? [`${file.replace(src, "src")}:${i + 1}`] : []));
    expect(leaks).toEqual([]);
  });
});
