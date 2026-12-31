// Rollup and rating field authoring write through the existing mutation paths (the schema FieldDef shape). These tests
// pin what the schema editor stores for a rollup/rating field, and what a star click saves.

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SchemaEditor, type FieldDef } from "../components/TagsPanel";
import { SchemaRow } from "../components/attributes/SchemaRow";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, api: vi.fn(async () => ({})) };
});
describe("SchemaEditor — rollup field authoring", () => {
  it("switching a field to rollup stores an aggregation op (not a plain value)", () => {
    const fields: FieldDef[] = [{ name: "total_hours", type: "number" }];
    let next: FieldDef[] = [];
    render(<SchemaEditor fields={fields} onChange={(f) => { next = f; }} />);

    // The type select offers a plain "Calculated (auto-total)" option that
    // still writes the underlying `rollup` config.
    const typeSelect = screen.getByDisplayValue("number");
    fireEvent.change(typeSelect, { target: { value: "rollup" } });

    expect(next[0]).toMatchObject({ rollup: { op: "count" } });
  });

  it("a sum rollup keeps an attr key to aggregate", () => {
    const fields: FieldDef[] = [{ name: "total_hours", type: "number", rollup: { op: "sum", attr: "hours" } } as FieldDef];
    let next: FieldDef[] = [];
    render(<SchemaEditor fields={fields} onChange={(f) => { next = f; }} />);

    // The "What to calculate" select is on the sum op; switching to max keeps
    // the attr (the displayed label is de-jargoned, but the value is the op).
    const opSelect = screen.getByTitle(/what to calculate/i);
    fireEvent.change(opSelect, { target: { value: "max" } });
    expect((next[0] as FieldDef & { rollup?: { op: string; attr?: string } }).rollup).toMatchObject({ op: "max", attr: "hours" });
  });
});

describe("SchemaRow — rating widget", () => {
  it("renders a star scale sized to field.max and saves the clicked star", () => {
    const onSave = vi.fn();
    const field = { name: "score", type: "rating", max: 4 } as FieldDef;
    render(<table><tbody><tr><SchemaRow field={field} value="2" allNodes={[]} onSave={onSave} /></tr></tbody></table>);

    const stars = screen.getAllByRole("radio");
    expect(stars).toHaveLength(4);
    // value "2" → first two stars on.
    expect(stars[1]!.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(stars[3]!); // click the 4th star
    expect(onSave).toHaveBeenCalledWith("4");
  });

  it("clicking the current rating clears it (toggle to empty)", () => {
    const onSave = vi.fn();
    const field = { name: "score", type: "rating" } as FieldDef; // default max 5
    render(<table><tbody><tr><SchemaRow field={field} value="3" allNodes={[]} onSave={onSave} /></tr></tbody></table>);
    const stars = screen.getAllByRole("radio");
    expect(stars).toHaveLength(5);
    fireEvent.click(stars[2]!); // the 3rd star == current rating
    // The shared StarRating widget clears to "" (delete-shaped attribute write),
    // which parseRating reads back as 0 — same outcome, no literal-0 row left.
    expect(onSave).toHaveBeenCalledWith("");
  });
});
